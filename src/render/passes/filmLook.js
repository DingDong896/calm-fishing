/**
 * The film look: AgX tone mapping with a muted grade (cool shadows, warm highlights, a little less
 * colour). It is one block of GLSL used in two places, so every preset has the same colours:
 *  - FilmPass.js runs it once per pixel at the end of the post-processing chain (Medium and up);
 *  - installFilmToneMapping() makes it three's CustomToneMapping, so a plain renderer.render()
 *    (the Low preset) is graded inside each material.
 *
 * Safe to import in Node (no DOM, no GPU work).
 */
import { CustomToneMapping, ShaderChunk } from 'three';

/** Grade settings. Change them here: both users of the look read the same numbers. */
export const GRADE = {
  contrast: 1.34,                 // power applied to the encoded tones; above 1 deepens the shadows
  gain: 1.05,                     // lifts the top end again, so highlights stay bright after the power
  lift: 0.030,                    // blacks are never quite black, as on film; keeps forest shade readable
  liftTint: [0.86, 1.0, 1.08],
  saturation: 0.92,               // AgX alone is already soft; 1 = leave as is
  greenMute: 0.34,                // extra desaturation of strong yellow-greens (game-like grass)
  highlightMute: 0.3,             // bright tones lose a little colour, like film does
  shadowTint: [0.94, 1.0, 1.035],
  highlightTint: [1.006, 1.002, 0.991],
};

const f = (n) => Number(n).toFixed(5);
const v3 = (a) => `vec3( ${a.map(f).join(', ')} )`;

/** vec3 filmToneMap( vec3 linearHdr ) -> display-linear 0..1. Expects exposure to be applied already. */
export const FILM_LOOK_GLSL = /* glsl */`
vec3 filmContrast( vec3 x ) {
	vec3 x2 = x * x;
	vec3 x4 = x2 * x2;
	return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

vec3 filmToneMap( vec3 color ) {
	// linear sRGB -> AgX working space (Rec. 2020 with the AgX inset), both matrices in one
	const mat3 toRec2020 = mat3( 0.6274, 0.0691, 0.0164, 0.3293, 0.9195, 0.0880, 0.0433, 0.0113, 0.8956 );
	const mat3 toSRGB = mat3( 1.6605, - 0.1246, - 0.0182, - 0.5876, 1.1329, - 0.1006, - 0.0728, - 0.0083, 1.1187 );
	const mat3 inset = mat3(
		0.856627153315983, 0.137318972929847, 0.11189821299995,
		0.0951212405381588, 0.761241990602591, 0.0767994186031903,
		0.0482516061458583, 0.101439036467562, 0.811302368396859 );
	const mat3 outset = mat3(
		1.1271005818144368, - 0.1413297634984383, - 0.14132976349843826,
		- 0.11060664309660323, 1.157823702216272, - 0.11060664309660294,
		- 0.016493938717834573, - 0.016493938717834257, 1.2519364065950405 );

	color = inset * ( toRec2020 * color );
	color = clamp( ( log2( max( color, 1e-10 ) ) + 12.47393 ) / 16.5, 0.0, 1.0 );
	color = filmContrast( color );

	// the grade, on encoded (roughly perceptual) tones
	color = pow( max( color, 0.0 ), vec3( ${f(GRADE.contrast)} ) ) * ${f(GRADE.gain)};
	color = color * ${f(1 - GRADE.lift)} + ${v3(GRADE.liftTint.map((n) => n * GRADE.lift))};
	float luma = dot( color, vec3( 0.2627, 0.6780, 0.0593 ) );
	float green = max( 0.0, color.g - max( color.b, color.r * 0.92 ) );
	float sat = ${f(GRADE.saturation)} - ${f(GRADE.greenMute)} * smoothstep( 0.02, 0.22, green )
		- ${f(GRADE.highlightMute)} * smoothstep( 0.55, 1.0, luma );
	color = luma + ( color - luma ) * sat;
	color *= mix( ${v3(GRADE.shadowTint)}, ${v3(GRADE.highlightTint)}, smoothstep( 0.12, 0.82, luma ) );

	color = outset * color;
	color = pow( max( color, 0.0 ), vec3( 2.2 ) );
	return clamp( toSRGB * color, 0.0, 1.0 );
}
`;

let installed = false;

/**
 * Put the film look behind three's CustomToneMapping. Must run before the first shader using it
 * compiles. Returns the constant to assign: renderer.toneMapping = installFilmToneMapping().
 */
export function installFilmToneMapping() {
  if (!installed) {
    const stub = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
    const chunk = ShaderChunk.tonemapping_pars_fragment;
    if (chunk.includes(stub)) {
      ShaderChunk.tonemapping_pars_fragment = chunk.replace(stub,
        `${FILM_LOOK_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return filmToneMap( color * toneMappingExposure ); }`);
    } else console.warn('Film look: tone mapping hook not found, colours will be ungraded');
    installed = true;
  }
  return CustomToneMapping;
}
