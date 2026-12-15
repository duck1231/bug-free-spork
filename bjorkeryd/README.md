# Björkeryd – webbprototyp (pausad)

Påbörjad three.js-version av stugan på landet. Arbetet är pausat eftersom spelet
byggs vidare i Unreal-projektet.

Status:
- `index.html`: alla menyer (vykort-start, sommarbok, garderob, patiens, brev, HUD)
- `js/core.js`: renderare, texturer, material, byggfunktioner, ljud
- `js/house.js`: stugan med rum, möbler, öppen spis, garderob och spegel
- `js/yard.js`, `js/patiens.js` och `js/game.js` är inte skrivna än, så sidan startar inte

Verktyg:
- `tools/rig_export.py` riggar Johans FBX-modeller (14 animationer) och exporterar
  GLB för webben eller FBX för Unreal:
  `python rig_export.py -- IN.fbx OUT.fbx`
- `tools/make_scene.py` lägger alla fyra riggade kläduppsättningarna i en Blender-scen sida vid sida, var och en med en loopande animation.
- `tools/verify_fbx.py` läser in en exporterad FBX igen och kontrollerar skelett, storlek, texturer och animationer.
