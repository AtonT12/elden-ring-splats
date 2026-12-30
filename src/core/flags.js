/* flags.js — runtime switches written once at boot by main.js and read by the
   generators (sdf/sample) and the renderer. A single mutable object keeps the
   old `ER.flags` timing contract without a global namespace. */
export var flags = {
  far: true,
  terrain: true,
  fog2: true,
  orient: true,
  softshadow: true
};
