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
// It shines with the sky's colour and the windows and signs of the nearest two
// McDonald's, as the flat glowing panels they are. The rest of the city isn't in
// it: that would mean drawing it twice.
import * as THREE from "three";
import { LOOK, YELLOW } from "./scene.js";

const PANELS = 4; // two McDonald's, each a window and a sign

const PARTS = /* glsl */ `
varying vec3 vPaved; // where in the world
uniform vec2 lying; // mm of water, and of snow
uniform float damped;
uniform float flatness; // 1 for what lies flat, 0 for a curb's side
uniform vec2 looks; // how high puddles fill, 0 to 1, and how much it all shines
uniform vec3 skyTop;
uniform vec3 skyLow;
uniform vec3 panelAt[ PANELS ]; // the middle
uniform vec3 panelSide[ PANELS ]; // from there to a side
uniform vec3 panelOut[ PANELS ]; // the way it faces
uniform float panelTall[ PANELS ]; // from the middle to the top
uniform vec3 panelColor;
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

// The light a flat glowing panel gives a spot: the share of all the spot can
// see that it fills, slant and all (Lambert's formula, an edge at a time; the
// fit for the angle is Hill and Heitz's).
vec3 along( vec3 a, vec3 b ) {
	float x = dot( a, b );
	float y = abs( x );
	float v = ( 0.8543985 + ( 0.4965155 + 0.0145206 * y ) * y ) / ( 3.4175940 + ( 4.1616724 + y ) * y );
	return cross( a, b ) * ( x > 0.0 ? v : 0.5 * inversesqrt( max( 1.0 - x * x, 1e-7 ) ) - v );
}
float filled( int i, vec3 up ) {
	vec3 to = panelAt[ i ] - vPaved;
	vec3 tall = vec3( 0.0, panelTall[ i ], 0.0 );
	vec3 a = normalize( to - panelSide[ i ] - tall );
	vec3 b = normalize( to + panelSide[ i ] - tall );
	vec3 c = normalize( to + panelSide[ i ] + tall );
	vec3 d = normalize( to - panelSide[ i ] + tall );
	vec3 f = along( a, b ) + along( b, c ) + along( c, d ) + along( d, a );
	return max( 0.0, dot( dot( f, to ) < 0.0 ? - f : f, up ) ); // right for what's all above the ground, as they are
}
// Only the front of a window: it's in a wall. A sign, the odd ones, has two faces.
float faces( int i ) {
	return i % 2 == 1 ? 1.0 : step( 0.0, dot( vPaved - panelAt[ i ], panelOut[ i ] ) );
}
// How much of what's seen in the pavement is the panel. rough: how uneven the
// wet is. That blurs it more the farther up it is, and more up and down
// than across, so it's drawn out toward whoever's looking.
float across( float x, float half_, float blur ) {
	return clamp( 0.5 + ( x + half_ ) / ( 2.0 * blur ), 0.0, 1.0 ) - clamp( 0.5 + ( x - half_ ) / ( 2.0 * blur ), 0.0, 1.0 );
}
float mirrored( int i, vec3 ray, float rough ) {
	float toward = dot( ray, panelOut[ i ] );
	float far = dot( panelAt[ i ] - vPaved, panelOut[ i ] ) / ( abs( toward ) < 1e-4 ? 1e-4 : toward );
	if ( far <= 0.0 ) return 0.0;
	vec3 hit = vPaved + ray * far - panelAt[ i ];
	float wide = length( panelSide[ i ] );
	float blur = 0.01 + 2.0 * rough * far;
	return across( dot( hit, panelSide[ i ] ) / wide, wide, 0.01 + blur * max( 0.15, ray.y ) ) * across( hit.y, panelTall[ i ], blur );
}
`;

const COLORED = /* glsl */ `
	{
		// How high the pavement is just here, 0 to 1. Far off it's all one, or it would flicker.
		float blur = smoothstep( 0.25, 1.5, length( fwidth( vPaved.xz ) ) );
		float rise = mix( 0.65 * bumps( vPaved.xz * 0.35 ) + 0.35 * bumps( vPaved.xz * 1.7 ), 0.5, blur );
		float damp = smoothstep( 0.0, 0.05, lying.x );
		puddled = flatness * smoothstep( 0.0, 0.06, looks.x * 1.06 * smoothstep( 0.1, 0.4, lying.x ) - rise ) * step( 0.1, lying.x ) * step( 0.001, looks.x );
		shining = max( smoothstep( 0.03, 0.2, lying.x ) * 0.6, puddled );
		snowed = flatness * smoothstep( -0.12, 0.12, 1.2 * smoothstep( 0.0, 1.5, lying.y ) - 0.1 - rise ) * smoothstep( 0.0, 0.05, lying.y );
		shining *= 1.0 - snowed;
		diffuseColor.rgb *= mix( 1.0, damped, damp ) * mix( 1.0, 0.75, puddled );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( SNOW ), snowed );
	}
`;

// Once it's lit by the rest: the panels' light, and then, if it's wet, the sky's
// share by Fresnel, and the panels again, mirrored.
const SHONE = /* glsl */ `
	{
		vec3 up = transformNormalByInverseViewMatrix( normal, viewMatrix );
		for ( int i = 0; i < PANELS; i ++ ) outgoingLight += diffuseColor.rgb * panelColor * filled( i, up ) * faces( i );
		if ( shining > 0.0 ) {
			vec3 seen = normalize( vPaved - cameraPosition );
			float square = saturate( - dot( up, seen ) );
			float fresnel = 0.02 + 0.98 * pow( 1.0 - square, 5.0 );
			vec3 ray = reflect( seen, up );
			vec3 shone = mix( skyLow, skyTop, square ) * SHINE;
			float rough = mix( 0.12, 0.025, puddled );
			for ( int i = 0; i < PANELS; i ++ ) shone = mix( shone, panelColor, mirrored( i, ray, rough ) * faces( i ) );
			outgoingLight = outgoingLight * ( 1.0 - fresnel * shining ) + shone * fresnel * shining * looks.y;
		}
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
  const panels = {
    panelAt: { value: Array.from({ length: PANELS }, () => new THREE.Vector3()) },
    panelSide: { value: Array.from({ length: PANELS }, () => new THREE.Vector3(1, 0, 0)) },
    panelOut: { value: Array.from({ length: PANELS }, () => new THREE.Vector3(0, 0, 1)) },
    panelTall: { value: Array(PANELS).fill(0) },
    panelColor: { value: new THREE.Color(0) },
  };
  const [top, low] = [new THREE.Color(0), new THREE.Color(0)];
  return {
    // what: road, walk or curb. Gives the material back.
    on(material, what) {
      const kind = what === "road" ? "road" : "walk";
      material.customProgramCacheKey = () => "pavement";
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, {
          lying: { value: lying[kind] }, damped: { value: LOOK.damp[kind] }, flatness: { value: what === "curb" ? 0 : 1 },
          ...panels, looks: { value: looks }, skyTop: { value: top }, skyLow: { value: low },
        });
        shader.vertexShader = `varying vec3 vPaved;\n${swap(shader.vertexShader, "#include <project_vertex>", "#include <project_vertex>\n\tvPaved = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;")}`;
        const constants = `#define SNOW ${number(LOOK.snow)}\n#define SHINE ${number(LOOK.shine)}\n#define PANELS ${PANELS}\n`;
        let f = swap(shader.fragmentShader, "#include <color_fragment>", `#include <color_fragment>\n${COLORED}`);
        f = swap(f, "#include <opaque_fragment>", `${SHONE}\n#include <opaque_fragment>`);
        // The bulbs that stand in for the panels everywhere else don't light it.
        f = swap(f, "#include <lights_fragment_begin>", swap(THREE.ShaderChunk.lights_fragment_begin, "( NUM_POINT_LIGHTS > 0 )", "( 0 > 0 )"));
        // After three.js's own parts, for its names.
        shader.fragmentShader = constants + swap(f, "void main() {", `${PARTS}\nvoid main() {`);
      };
      return material;
    },
    // From buildStores (scene.js), whose panels move to whichever McDonald's is nearest.
    setPanels(list) {
      list.forEach(({ at, side, out, tall }, i) => {
        panels.panelAt.value[i].copy(at);
        panels.panelSide.value[i].copy(side);
        panels.panelOut.value[i].copy(out);
        panels.panelTall.value[i] = tall;
      });
    },
    // mm: road's water, its snow, the sidewalk's. The sky's colours, overhead and low.
    set([roadWater, roadSnow, walkWater, walkSnow], overhead, horizon, { puddles, shine, panel }) {
      panels.panelColor.value.set(YELLOW).multiplyScalar(panel);
      looks.set(puddles, shine);
      lying.road.set(roadWater, roadSnow);
      lying.walk.set(walkWater, walkSnow);
      top.copy(overhead);
      low.copy(horizon);
    },
  };
}
