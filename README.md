# Fix Illegal Rotations

A [Blockbench](https://www.blockbench.net/) plugin that finds cubes with rotations that are **invalid for Java models** and fixes them automatically based on your project type.

## The problem

Java block/item models only accept a rotation on **one single axis**, and only with the values `-45`, `-22.5`, `0`, `22.5`, `45` (up to Minecraft 1.21.10 — from 1.21.11 rotations are free). Any other rotation is "illegal" and won't export correctly. This plugin detects those cubes and corrects them.

## What it does

The plugin adds three actions to the **Tools** menu:

- **Find Illegal Rotations** — scans the project and selects every cube whose rotation is invalid, listing them in a dialog.
- **Fix Illegal Rotations** — corrects the illegal rotations using the best strategy for the current format (see below).
- **Restore Java Block/Item** — the inverse of the bone fix: moves rotations from bones back onto cubes, removes the helper `_rot` bones, and converts the project back to Java Block/Item.

### Fix strategies

The correct fix depends on the project format:

- **Java Block/Item** (vanilla items, e.g. paper with custom model data): either set the model version to **1.21.11+** (keeping the rotations exactly, since free rotations are then valid), or approximate to the nearest legal value for older versions. Approximation bakes any multiple of 90° losslessly into the cube geometry and snaps the remainder, so e.g. `-67.5°` becomes `-90°` baked `+ 22.5°` legal = an **exact** result. Worst-case error is 11.25° on one axis.
- **Bone rig formats** (Generic Model, GeckoLib, ...): each illegal cube's rotation is moved into a **bone** with the same pivot, leaving the cube at `0,0,0`. The model stays **visually identical**. Sibling cubes sharing rotation and pivot reuse a single bone to keep the outliner clean.
- **Formats without a bone rig**: the plugin offers to convert the project to Generic Model first, then applies the bone fix.

All actions support **undo** (`Ctrl+Z`).

## Installation

### From a file (recommended)

1. Download [`fix_illegal_rotations.js`](fix_illegal_rotations.js).
2. In Blockbench, open **File → Plugins**.
3. Click the **Load Plugin from File** icon (top right of the plugin window) and select the downloaded file.

### From URL

In **File → Plugins → Load Plugin from URL**, paste:

```
https://raw.githubusercontent.com/Rickylachow/fix-illegal-rotations/main/fix_illegal_rotations.js
```

## Requirements

- Blockbench **4.8.0** or later.

---

Made by **Rickylachow**.
