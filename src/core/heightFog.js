/**
 * Height fog with aerial perspective for every fogged material in the game.
 *
 * Importing installHeightFog() and calling it once, before the first material compiles, replaces the
 * text of three's fog shader chunks. After that any material with `fog: true` gets:
 *   - haze that grows slowly up close and fast in the distance, like FogExp2, so scene.fog.density and
 *     the View distance setting keep working;
 *   - less haze higher up (it lies on the water), measured along the whole line of sight;
 *   - red light lost last and blue light scattered in first, so far things turn pale blue;
 *   - a warm glow when looking toward the sun;
 *   - a limit to the haze on things that stand above the water, so the island seen from far out stays a
 *     misty shape like the hills behind it. Only the sea itself melts into the horizon completely.
 * The sky dome and the mountains (world/Sky.js, world/Mountains.js) use the same atmosphere() colour,
 * so the far sea ends up exactly the colour of the horizon behind it.
 *
 * Only the fog object made by createHeightFog() behaves this way. Any other FogExp2 put in scene.fog
 * (under water, for example) is drawn as plain even fog in its own colour; putting the original object
 * back switches the height fog on again. syncHeightFog(scene) notices the change; Sky.js calls it
 * before every render.
 *
 * Own ShaderMaterials: spread `heightFogUniforms()` into the uniforms, set fog: true, include
 * <fog_pars_vertex>, <fog_vertex> (needs mvPosition), <fog_pars_fragment> and <fog_fragment>.
 * Without those uniforms the material still works and gets plain FogExp2.
 */
import { Color, FogExp2, ShaderChunk, ShaderLib, UniformsLib, Vector3 } from 'three';

/** Colours are linear radiance; the horizon away from the sun sits a little under 1. */
export const ATMOSPHERE = {
  haze: [0.84, 0.925, 1.02],   // horizon colour with the sun behind you
  sunHaze: [0.95, 0.70, 0.47],  // added toward the sun
  falloff: 1 / 26,              // haze halves about every 18 m of height
  floor: 0.22,                  // share of the haze that does not thin out with height
};

// One object shared by reference by every material, so changing it here changes it everywhere
// (three copies uniform values per material, but keeps references to plain objects).
const shared = {
  on: 0,
  falloff: ATMOSPHERE.falloff,
  base: ATMOSPHERE.floor,
  sunDir: new Vector3(0, 1, 0),
  sunHaze: new Color().setRGB(...ATMOSPHERE.sunHaze),
};

/** The colour of endless haze in a direction. `sunHaze` is added around the sun's side of the sky. */
export const ATMOSPHERE_GLSL = /* glsl */`
vec3 atmosphere( vec3 dir, vec3 haze, vec3 sunHaze, vec3 sunDir ) {
	float s = 0.5 + 0.5 * dot( dir, sunDir );
	float s2 = s * s;
	return haze + sunHaze * ( 1.6 * s2 * s2 * s2 );
}
`;

// The ray is worked out from mvPosition, which already includes instancing, batching and skinning.
const VERTEX_PARS = /* glsl */`
#ifdef USE_FOG
	varying vec3 vFogRay;
#endif
`;
const VERTEX = /* glsl */`
#ifdef USE_FOG
	vFogRay = mvPosition.xyz * mat3( viewMatrix ); // camera to point, in world axes
#endif
`;
const FRAGMENT_PARS = /* glsl */`
#ifdef USE_FOG
	#define HEIGHT_FOG_PARS
	uniform vec3 fogColor;
	varying vec3 vFogRay;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	struct HeightFog { float on; float falloff; float base; vec3 sunDir; vec3 sunHaze; };
	uniform HeightFog heightFog;
	${ATMOSPHERE_GLSL}
	// rgb = how much of the surface still gets through; col = the haze in front of it
	vec3 fogTransmittance( vec3 ray, out vec3 col ) {
		float len = length( ray );
		col = fogColor;
		#ifdef FOG_EXP2
			float d = len * fogDensity;
			float tau = d * d;
			if ( heightFog.on < 0.5 ) return vec3( exp( - tau ) );
			// average haze along the line of sight. A mirrored camera sits below the water; its light
			// travels down to the surface and up again, so its depth counts as height
			float from = abs( cameraPosition.y );
			float rise = heightFog.falloff * ( max( cameraPosition.y + ray.y, 0.0 ) - from );
			float thin = abs( rise ) < 0.001 ? 1.0 : ( 1.0 - exp( - rise ) ) / rise;
			thin *= exp( - heightFog.falloff * from );
			tau = ( tau + d * 0.07 ) * mix( thin, 1.0, heightFog.base );
			float limit = 2.1 * smoothstep( 0.6, 4.0, cameraPosition.y + ray.y ); // 1 / most haze; matches the nearest hills
			if ( limit > 0.001 ) tau = ( 1.0 - exp( - tau * limit ) ) / limit;
			col = atmosphere( ray / max( len, 0.001 ), fogColor, heightFog.sunHaze, heightFog.sunDir );
			return exp( - tau * vec3( 0.86, 1.0, 1.2 ) );
		#else
			return vec3( 1.0 - smoothstep( fogNear, fogFar, len ) );
		#endif
	}
#endif
`;
// Haze is light, so it has to be mixed in before tone mapping. three does it afterwards, which only
// shows when drawing straight to the canvas (Low). So the tone mapping chunk applies it first, and the
// fog chunk catches shaders that have no tone mapping of their own.
const FRAGMENT = /* glsl */`
#if defined( USE_FOG ) && defined( HEIGHT_FOG_PARS ) && ! defined( HEIGHT_FOG_DONE )
	#define HEIGHT_FOG_DONE
	{
		vec3 fogCol;
		vec3 fogT = fogTransmittance( vFogRay, fogCol );
		gl_FragColor.rgb = mix( fogCol, gl_FragColor.rgb, fogT );
	}
#endif
`;

let installed = false;

/** Swap the fog shader chunks. Call before anything compiles; safe to call again. */
export function installHeightFog() {
  if (installed) return;
  installed = true;
  ShaderChunk.fog_pars_vertex = VERTEX_PARS;
  ShaderChunk.fog_vertex = VERTEX;
  ShaderChunk.fog_pars_fragment = FRAGMENT_PARS;
  ShaderChunk.fog_fragment = FRAGMENT;
  ShaderChunk.tonemapping_fragment = FRAGMENT + ShaderChunk.tonemapping_fragment;
  UniformsLib.fog.heightFog = { value: shared };
  for (const k in ShaderLib) {
    const u = ShaderLib[k].uniforms;
    if (u?.fogColor) u.heightFog = { value: shared };
  }
}

/** The uniform a hand-written ShaderMaterial needs on top of three's own fog uniforms. */
export const heightFogUniforms = () => ({ heightFog: { value: shared } });

/** The fog for scene.fog. `color` is the haze with the sun behind you. */
export function createHeightFog(sunDir, density = 0.0036) {
  const fog = new FogExp2(0xffffff, density);
  fog.name = 'height-fog';
  fog.isHeightFog = true;
  fog.color.setRGB(...ATMOSPHERE.haze);
  shared.sunDir.copy(sunDir).normalize();
  return fog;
}

/** Match the shader to whatever scene.fog is now. Returns true while the height fog is active. */
export function syncHeightFog(scene) {
  const on = !!scene.fog?.isHeightFog;
  shared.on = on ? 1 : 0;
  return on;
}
