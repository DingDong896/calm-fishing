/**
 * Two-step sun shadows. The sun's own shadow map is a small sharp box around the player. A second,
 * wide map covers the whole island and is only redrawn now and then (see PostFX.js), so far trees
 * and houses stay grounded for almost no cost.
 *
 * The wide map belongs to a black helper DirectionalLight that comes right after the sun. This
 * patch makes light 0 blend from its own map into the helper's map at the edge of the sharp box,
 * and skips the helper's (black) lighting. With one shadow light, or none, the shader is unchanged.
 *
 * Safe to import in Node.
 */
import { ShaderChunk } from 'three';

const PARS = /* glsl */`
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS == 2 && defined( SHADOWMAP_TYPE_PCF )

	#define SUN_SHADOW_PAIR

	float getSunPairShadow( DirectionalLightShadow nearS, DirectionalLightShadow farS ) {

		vec3 c = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
		vec2 edge = min( c.xy, 1.0 - c.xy );
		float inside = smoothstep( 0.0, 0.1, min( edge.x, edge.y ) ) * step( c.z, 1.0 ) * step( 0.0, c.z );
		float sharp = 1.0, wide = 1.0;
		if ( inside > 0.0 ) sharp = getShadow( directionalShadowMap[ 0 ], nearS.shadowMapSize, nearS.shadowIntensity, nearS.shadowBias, nearS.shadowRadius, vDirectionalShadowCoord[ 0 ] );
		if ( inside < 1.0 ) wide = getShadow( directionalShadowMap[ 1 ], farS.shadowMapSize, farS.shadowIntensity, farS.shadowBias, farS.shadowRadius, vDirectionalShadowCoord[ 1 ] );
		return mix( wide, sharp, inside );

	}

#endif
`;

const LOOP_CALL = /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \][^;]*;/;

let state = null;

/** Patch the shader chunks once, before any material compiles. Returns false if three changed too much. */
export function installShadowCascade() {
  if (state !== null) return state;
  const frag = ShaderChunk.lights_fragment_begin;
  const at = frag.search(LOOP_CALL);
  const endMark = '#pragma unroll_loop_end';
  const re = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  const reAt = at < 0 ? -1 : frag.indexOf(re, at);
  if (at < 0 || reAt < 0 || reAt > frag.indexOf(endMark, at)) {
    console.warn('Wide shadow map skipped: the lighting shader has changed');
    return (state = false);
  }
  const call = frag.match(LOOP_CALL)[0];
  const patched = frag.slice(0, reAt)
    + `#if ! defined( SUN_SHADOW_PAIR ) || UNROLLED_LOOP_INDEX != 1\n\t\t${re}\n\t\t#endif`
    + frag.slice(reAt + re.length);
  ShaderChunk.lights_fragment_begin = patched.replace(LOOP_CALL, () => `
		#ifdef SUN_SHADOW_PAIR
			#if UNROLLED_LOOP_INDEX == 0
			directLight.color *= ( directLight.visible && receiveShadow ) ? getSunPairShadow( directionalLightShadows[ 0 ], directionalLightShadows[ 1 ] ) : 1.0;
			#endif
		#else
			${call}
		#endif`);
  ShaderChunk.shadowmap_pars_fragment += PARS;
  return (state = true);
}
