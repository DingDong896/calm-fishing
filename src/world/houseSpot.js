/**
 * Where the player's cottage stands (plain numbers, no Three.js, so terrain and
 * scatter code can use it). Interior floor = 6 m x 5 m = the 12 x 10 build grid
 * at 0.5 m per cell; the door is in the middle of the south (+z) wall.
 */
export const HOUSE = { x: -17, z: 11, w: 6.5, d: 5.5, floorY: 2.95, wall: 0.25 };
