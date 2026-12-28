// Wet and snowy pavement: what 0 to a few mm of water, and of snow, look like
// on the road, the sidewalk and the curb. How much there is comes from
// elsewhere: the weather buttons (WEATHER in scene.js), or, live, the recorder
// (recorder/api/src/pavement.ts).
//
//   up to 0.05 mm  damp: darker
//   to 0.2 mm      wet: dark, and it shines
//   past that      puddles, from the low spots up: always the same ones
//
// At 0.4 mm, 12 minutes of ordinary rain, they've filled as far as they will.
//
// The shine is the sky's colour and the nearest McDonald's glow. It isn't a
// mirror: that would mean drawing the city twice.
import * as THREE from "three";
import { LOOK } from "./scene.js";

const PARTS = /* glsl */ `
varying vec2 vPaved;
uniform vec2 lying; // mm of water, and of snow
uniform float damped;
uniform float flatness; // 1 for what lies flat, 0 for a curb's side
uniform vec2 looks; // how high puddles fill, 0 to 1, and how much it all shines
uniform vec3 skyTop;
uniform vec3 skyLow;
float shining; // how wet it looks here, 0 to 1
float puddled;
float snowed;

float spot( vec2 p ) {
	p = mod( p, 1024.0 ); // small numbers, for phones
	return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
}
float bumps( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = p - i;
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( spot( i ), spot( i + vec2( 1.0, 0.0 ) ), f.x ), mix( spot( i + vec2( 0.0, 1.0 ) ), spot( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
`;

const COLORED = /* glsl */ `
	{
		// How high the pavement is just here, 0 to 1. Far off it's all one, or it would flicker.
		float blur = smoothstep( 0.25, 1.5, length( fwidth( vPaved ) ) );
		float rise = mix( 0.65 * bumps( vPaved * 0.35 ) + 0.35 * bumps( vPaved * 1.7 ), 0.5, blur );
		float damp = smoothstep( 0.0, 0.05, lying.x );
		puddled = flatness * smoothstep( 0.0, 0.06, looks.x * 1.06 * smoothstep( 0.1, 0.4, lying.x ) - rise ) * step( 0.1, lying.x ) * step( 0.001, looks.x );
		shining = max( smoothstep( 0.03, 0.2, lying.x ) * 0.6, puddled );
		snowed = flatness * smoothstep( -0.12, 0.12, 1.2 * smoothstep( 0.0, 1.5, lying.y ) - 0.1 - rise ) * smoothstep( 0.0, 0.05, lying.y );
		shining *= 1.0 - snowed;
		diffuseColor.rgb *= mix( 1.0, damped, damp ) * mix( 1.0, 0.75, puddled );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( SNOW ), snowed );
	}
`;

// Once it's lit: Fresnel's share of the sky, and a glint of each lamp, long
// down the street as they are on a wet one.
const SHONE = /* glsl */ `
	if ( shining > 0.0 ) {
		float across = saturate( dot( normal, geometryViewDir ) );
		float fresnel = 0.02 + 0.98 * pow( 1.0 - across, 5.0 );
		vec3 shone = mix( skyLow, skyTop, across ) * fresnel * SHINE * looks.y;
		#if NUM_POINT_LIGHTS > 0
			float tight = mix( 24.0, 160.0, puddled );
			IncidentLight lamp;
			#pragma unroll_loop_start
			for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
				{ // three.js writes this out once for each lamp
					getPointLightInfo( pointLights[ i ], geometryPosition, lamp );
					vec3 between = normalize( lamp.direction + geometryViewDir );
					float met = 0.02 + 0.98 * pow( 1.0 - saturate( dot( geometryViewDir, between ) ), 5.0 );
					shone += lamp.color * GLARE * looks.y * met * ( tight + 2.0 ) * 0.125 * RECIPROCAL_PI * pow( saturate( dot( normal, between ) ), tight ) * saturate( dot( normal, lamp.direction ) );
				}
			}
			#pragma unroll_loop_end
		#endif
		outgoingLight = outgoingLight * ( 1.0 - fresnel * shining ) + shone * shining;
	}
`;

const number = (v) => v.toFixed(4);
const swap = (code, a, b) => {
  if (!code.includes(a)) throw new Error(`three.js's shader has no ${a}`); // after an upgrade
  return code.replace(a, () => b);
};

export function createPavement() {
  const lying = { road: new THREE.Vector2(), walk: new THREE.Vector2() };
  const looks = new THREE.Vector2();
  const [top, low] = [new THREE.Color(0), new THREE.Color(0)];
  return {
    // what: road, walk or curb. Gives the material back.
    on(material, what) {
      const kind = what === "road" ? "road" : "walk";
      material.customProgramCacheKey = () => "pavement";
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, {
          lying: { value: lying[kind] }, damped: { value: LOOK.damp[kind] }, flatness: { value: what === "curb" ? 0 : 1 },
          looks: { value: looks }, skyTop: { value: top }, skyLow: { value: low },
        });
        shader.vertexShader = `varying vec2 vPaved;\n${swap(shader.vertexShader, "#include <project_vertex>", "#include <project_vertex>\n\tvPaved = ( modelMatrix * vec4( transformed, 1.0 ) ).xz;")}`;
        const constants = `#define SNOW ${number(LOOK.snow)}\n#define SHINE ${number(LOOK.shine)}\n#define GLARE ${number(LOOK.glare)}\n`;
        let f = swap(shader.fragmentShader, "#include <color_fragment>", `#include <color_fragment>\n${COLORED}`);
        f = swap(f, "#include <opaque_fragment>", `${SHONE}\n#include <opaque_fragment>`);
        // After three.js's own parts, for its names.
        shader.fragmentShader = constants + swap(f, "void main() {", `${PARTS}\nvoid main() {`);
      };
      return material;
    },
    // mm: road's water, its snow, the sidewalk's. The sky's colours, overhead and low.
    set([roadWater, roadSnow, walkWater, walkSnow], overhead, horizon, { puddles, shine }) {
      looks.set(puddles, shine);
      lying.road.set(roadWater, roadSnow);
      lying.walk.set(walkWater, walkSnow);
      top.copy(overhead);
      low.copy(horizon);
    },
  };
}
