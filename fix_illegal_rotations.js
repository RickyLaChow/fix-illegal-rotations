(function () {
	'use strict';

	const PLUGIN_ID = 'fix_illegal_rotations';
	const LEGAL_VALUES = [-45, -22.5, 0, 22.5, 45];
	const EPSILON = 0.0001;

	let fixAction;
	let findAction;
	let restoreAction;

	function isLegalValue(value) {
		return LEGAL_VALUES.some(legal => Math.abs(value - legal) < EPSILON);
	}

	/**
	 * A cube rotation is legal for Java block/item models when at most
	 * one axis is non-zero and that value is one of -45, -22.5, 0, 22.5, 45.
	 */
	function hasIllegalRotation(cube) {
		if (!cube.rotation) return false;
		const nonZeroAxes = cube.rotation.filter(v => Math.abs(v) > EPSILON);
		if (nonZeroAxes.length === 0) return false;
		if (nonZeroAxes.length > 1) return true;
		return !isLegalValue(nonZeroAxes[0]);
	}

	// In Java Block/Item projects set to version 1.21.11+, Minecraft accepts
	// free rotations, so nothing is illegal (Format.rotation_limit is false).
	function freeRotationsAllowed() {
		return Format.id === 'java_block' && !Format.rotation_limit;
	}

	function getIllegalCubes() {
		if (freeRotationsAllowed()) return [];
		return Cube.all.filter(hasIllegalRotation);
	}

	function selectCubes(cubes) {
		unselectAll();
		cubes.forEach(cube => cube.selectLow());
		updateSelection();
	}

	/**
	 * Moves illegal cube rotations into bones, creating as few bones as
	 * possible. Bone and cubes share the same pivot and the same euler order
	 * (Format.euler_order), so the visual result is identical.
	 * Only meaningful in bone rig formats (Generic Model, GeckoLib, ...).
	 *
	 * - Cubes with no rotation are never touched.
	 * - Sibling cubes with identical rotation AND pivot share one bone:
	 *   same rotation around the same pivot = same transform.
	 * - If those cubes are the only children of a group without rotation,
	 *   the rotation is moved onto that existing group instead of creating
	 *   a new bone (changing a group pivot alone doesn't move anything).
	 */
	function roundKey(values) {
		return values.map(v => Math.round(v / EPSILON) * EPSILON).join(',');
	}

	function tryReuseParentGroup(cubes) {
		const parent = cubes[0].parent;
		if (!(parent instanceof Group)) return false;
		if (!parent.rotation.allEqual(0)) return false;
		if (parent.children.length !== cubes.length) return false;
		if (!parent.children.every(child => cubes.includes(child))) return false;

		parent.extend({
			origin: cubes[0].origin.slice(),
			rotation: cubes[0].rotation.slice()
		});
		cubes.forEach(cube => cube.extend({ rotation: [0, 0, 0] }));
		return true;
	}

	function applyBoneFix(illegal) {
		Undo.initEdit({ elements: illegal, outliner: true });

		// Bucket cubes by parent + rotation + pivot
		const buckets = new Map();
		illegal.forEach(cube => {
			if (cube.rotation.every(v => Math.abs(v) < EPSILON)) return;
			const parentId = cube.parent instanceof Group ? cube.parent.uuid : 'root';
			const key = parentId + '|' + roundKey(cube.rotation) + '|' + roundKey(cube.origin);
			if (!buckets.has(key)) buckets.set(key, []);
			buckets.get(key).push(cube);
		});

		let bonesCreated = 0;
		let groupsReused = 0;
		buckets.forEach(cubes => {
			if (tryReuseParentGroup(cubes)) {
				groupsReused++;
				return;
			}
			const bone = new Group({
				name: cubes[0].name + '_rot',
				origin: cubes[0].origin.slice(),
				rotation: cubes[0].rotation.slice()
			});
			bone.sortInBefore(cubes[0]);
			bone.init();
			cubes.forEach(cube => {
				cube.addTo(bone);
				cube.extend({ rotation: [0, 0, 0] });
			});
			bonesCreated++;
		});

		Canvas.updateAll();
		Undo.finishEdit('Fix illegal rotations (bones)');

		const parts = [];
		if (bonesCreated) parts.push(`${bonesCreated} bone ${bonesCreated === 1 ? 'creato' : 'creati'}`);
		if (groupsReused) parts.push(`${groupsReused} ${groupsReused === 1 ? 'gruppo esistente riutilizzato' : 'gruppi esistenti riutilizzati'}`);
		Blockbench.showQuickMessage(
			`${illegal.length} ${illegal.length === 1 ? 'cubo corretto' : 'cubi corretti'}: ${parts.join(', ')}`,
			3500
		);
	}

	/**
	 * Best legal approximation for vanilla Java models (MC <= 1.21.10).
	 *
	 * Any multiple of 90° can be baked into the cube GEOMETRY losslessly
	 * (Cube.roll swaps dimensions, faces and UVs), and the cube keeps a
	 * single legal rotation on top. So -67.5° becomes: -90° baked + 22.5°
	 * on the cube = EXACT. -67° becomes -90° + 22.5° = 0.5° of error,
	 * instead of the 22° a plain snap to -45° would cause.
	 *
	 * The search space is all 24 axis-aligned orientations (reachable via
	 * 90° rolls) combined with the 13 legal single-axis rotations; the
	 * closest combination to the original rotation wins. This also gives
	 * the best possible fit for multi-axis rotations. Worst case error
	 * is 11.25° on one axis.
	 */
	let ORIENTATIONS = null;
	let LEGAL_CANDIDATES = null;

	function quatKey(q) {
		let c = [q.x, q.y, q.z, q.w];
		for (const comp of c) {
			if (Math.abs(comp) > 0.001) {
				if (comp < 0) c = c.map(v => -v);
				break;
			}
		}
		return c.map(v => Math.round(v * 1000)).join(',');
	}

	function buildSearchSpace() {
		if (ORIENTATIONS) return;
		// Cube.roll's rotateCoord pairs the off-axes as (y,z) for X, (x,z)
		// for Y and (x,y) for Z: cyclic order for X and Z (+90°), but
		// anti-cyclic for Y, so a Y roll is actually -90°.
		const rollQuats = [0, 1, 2].map(axis => {
			const v = [0, 0, 0];
			v[axis] = 1;
			const angle = axis === 1 ? -Math.PI / 2 : Math.PI / 2;
			return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...v), angle);
		});
		const seen = new Set([quatKey(new THREE.Quaternion())]);
		const queue = [{ quat: new THREE.Quaternion(), seq: [] }];
		ORIENTATIONS = [];
		while (queue.length) {
			const node = queue.shift();
			ORIENTATIONS.push(node);
			if (node.seq.length >= 5) continue;
			for (let axis = 0; axis < 3; axis++) {
				const q = rollQuats[axis].clone().multiply(node.quat);
				const key = quatKey(q);
				if (!seen.has(key)) {
					seen.add(key);
					queue.push({ quat: q, seq: node.seq.concat(axis) });
				}
			}
		}
		LEGAL_CANDIDATES = [{ axis: 0, value: 0, quat: new THREE.Quaternion() }];
		[0, 1, 2].forEach(axis => {
			[-45, -22.5, 22.5, 45].forEach(value => {
				const v = [0, 0, 0];
				v[axis] = 1;
				LEGAL_CANDIDATES.push({
					axis, value,
					quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...v), Math.degToRad(value))
				});
			});
		});
	}

	function bestLegalApproximation(cube) {
		buildSearchSpace();
		const order = Format.euler_order || 'XYZ';
		const target = new THREE.Quaternion().setFromEuler(new THREE.Euler(
			Math.degToRad(cube.rotation[0]),
			Math.degToRad(cube.rotation[1]),
			Math.degToRad(cube.rotation[2]),
			order
		));
		let best = null;
		ORIENTATIONS.forEach(o => {
			LEGAL_CANDIDATES.forEach(cand => {
				// cube.rotation applies on top of the baked geometry: total = L * O
				const total = cand.quat.clone().multiply(o.quat);
				const angle = 2 * Math.acos(Math.min(1, Math.abs(total.dot(target))));
				if (!best || angle < best.angle) {
					best = { angle, seq: o.seq, axis: cand.axis, value: cand.value };
				}
			});
		});
		return best;
	}

	// Same coordinate math as Cube.roll, used to pre-check that every
	// intermediate orientation stays within the format's size limits
	// (roll refuses to run otherwise, which would leave the cube half-rotated).
	function rotateCoordSim(arr, axis, origin) {
		const [a1, a2] = axis === 0 ? [1, 2] : (axis === 1 ? [0, 2] : [0, 1]);
		const d1 = arr[a1] - origin[a1];
		const d2 = arr[a2] - origin[a2];
		arr[a1] = origin[a1] - d2;
		arr[a2] = origin[a2] + d1;
	}

	function canApplyRolls(cube, seq) {
		if (!Format.cube_size_limiter || settings.deactivate_size_limit.value) return true;
		const from = cube.from.slice();
		const to = cube.to.slice();
		for (const axis of seq) {
			if (axis === 2) {
				[from[1], to[1]] = [to[1], from[1]];
			} else {
				[from[2], to[2]] = [to[2], from[2]];
			}
			rotateCoordSim(from, axis, cube.origin);
			rotateCoordSim(to, axis, cube.origin);
			if (Format.cube_size_limiter.test(cube, { from, to })) return false;
		}
		return true;
	}

	// Plain fallback: dominant axis only, rounded to a legal value
	function snapToLegal(cube) {
		const rot = cube.rotation;
		let axis = 0;
		for (let i = 1; i < 3; i++) {
			if (Math.abs(rot[i]) > Math.abs(rot[axis])) axis = i;
		}
		const value = Math.clamp(Math.round(rot[axis] / 22.5) * 22.5, -45, 45);
		const newRot = [0, 0, 0];
		newRot[axis] = value;
		cube.extend({ rotation: newRot });
	}

	function applyApproxFix(illegal) {
		Undo.initEdit({ elements: illegal });

		let exact = 0;
		let approximated = 0;
		let fallback = 0;
		let maxError = 0;

		illegal.forEach(cube => {
			const best = bestLegalApproximation(cube);
			if (best && canApplyRolls(cube, best.seq)) {
				best.seq.forEach(axis => cube.roll(axis, 1));
				// roll shuffles cube.rotation while baking: overwrite with
				// the final legal rotation
				const rot = [0, 0, 0];
				rot[best.axis] = best.value;
				cube.extend({ rotation: rot });

				const errorDeg = Math.radToDeg(best.angle);
				if (errorDeg < 0.01) {
					exact++;
				} else {
					approximated++;
					maxError = Math.max(maxError, errorDeg);
				}
			} else {
				snapToLegal(cube);
				fallback++;
			}
		});

		Canvas.updateAll();
		Undo.finishEdit('Approximate illegal rotations');

		const parts = [];
		if (exact) parts.push(`${exact} ${exact === 1 ? 'corretto esattamente' : 'corretti esattamente'}`);
		if (approximated) parts.push(`${approximated} ${approximated === 1 ? 'approssimato' : 'approssimati'} (errore max ${maxError.toFixed(1)}°)`);
		if (fallback) parts.push(`${fallback} arrotondati (fuori limiti)`);
		Blockbench.showQuickMessage(`${illegal.length} ${illegal.length === 1 ? 'cubo' : 'cubi'}: ${parts.join(', ')}`, 4000);
	}

	function setModernJavaVersion() {
		Project.java_block_version = '1.21.11';
		if (typeof Validator !== 'undefined') Validator.validate();
		Blockbench.showQuickMessage('Versione del modello impostata a 1.21.11+: le rotazioni libere ora sono valide', 4000);
	}

	function fixIllegalRotations() {
		if (freeRotationsAllowed()) {
			Blockbench.showQuickMessage('Questo progetto è impostato su Minecraft 1.21.11+: tutte le rotazioni sono già valide', 4000);
			return;
		}

		const illegal = getIllegalCubes();
		if (illegal.length === 0) {
			Blockbench.showQuickMessage('Nessuna rotazione illegale trovata', 2000);
			return;
		}

		// Vanilla Java item/block model: the exported JSON has no bones, so
		// the only real options are targeting MC 1.21.11+ (free rotations)
		// or snapping to the closest legal value.
		if (Format.id === 'java_block') {
			Blockbench.showMessageBox({
				title: `Rotazioni illegali: ${illegal.length}`,
				message: 'Questo è un modello item/block vanilla: nel JSON esportato i bone non esistono, ' +
					'quindi le rotazioni illegali non possono essere spostate in bone.<br><br>' +
					'<b>Opzione 1 — Approssima (MC qualsiasi versione):</b> le rotazioni a 90° vengono "cotte" ' +
					'nella geometria del cubo (senza perdita) e il resto viene arrotondato al valore legale più vicino. ' +
					'Esempio: -67.5° = -90° cotto + 22.5° legale = risultato esatto. ' +
					'Errore massimo: 11.25° su un asse (poco più alto per rotazioni su più assi).<br><br>' +
					'<b>Opzione 2 — Minecraft 1.21.11+:</b> imposta la versione del modello a 1.21.11+. ' +
					'Le rotazioni libere diventano valide e il modello resta identico, ' +
					'ma il resource pack funziona solo su MC 1.21.11 o successivo.',
				buttons: ['Approssima al meglio', 'Imposta MC 1.21.11+', 'Annulla'],
				confirm: 0,
				cancel: 2,
				width: 540
			}, button => {
				if (button === 0) {
					applyApproxFix(illegal);
				} else if (button === 1) {
					setModernJavaVersion();
				}
			});
			return;
		}

		// Formats without bone rig: bone rotations are neither displayed nor
		// exported, wrapping would visually break the model. Offer conversion.
		if (!Format.bone_rig) {
			Blockbench.showMessageBox({
				title: 'Formato senza bone rig',
				message: `Il formato corrente (<b>${Format.name}</b>) non supporta la rotazione dei bone. ` +
					'Per spostare le rotazioni illegali nei bone, il progetto va convertito in <b>Generic Model</b>.<br><br>' +
					`Cubi con rotazioni illegali trovati: <b>${illegal.length}</b>`,
				buttons: ['Converti in Generic Model e correggi', 'Annulla'],
				confirm: 0,
				cancel: 1
			}, button => {
				if (button === 0) {
					Formats.free.convertTo();
					const stillIllegal = getIllegalCubes();
					if (stillIllegal.length) applyBoneFix(stillIllegal);
				}
			});
			return;
		}

		// Bone rig formats (Generic Model, GeckoLib, ...): move the rotation
		// into a bone, keep the cube at 0,0,0. Visually identical.
		applyBoneFix(illegal);
	}

	/**
	 * Inverse of the bone fix: moves rotations from bones back onto their
	 * cubes, removes the helper "_rot" bones, then converts the project back
	 * to Java Block/Item. Doing this BEFORE converting is essential:
	 * Blockbench's convertTo() silently zeroes all group rotations when the
	 * target format has no bone rig, and it also wipes the undo history.
	 */
	function canUnbakeInPlace(group) {
		return group.children.length > 0 &&
			group.children.every(child =>
				child instanceof Cube &&
				child.rotation.allEqual(0) &&
				child.origin.every((v, i) => Math.abs(v - group.origin[i]) < EPSILON)
			);
	}

	function getDeepestRotatedGroup() {
		let deepest = null;
		let max = -1;
		Group.all.forEach(group => {
			if (group.rotation.allEqual(0)) return;
			const depth = group.getAllAncestors().length;
			if (depth > max) {
				max = depth;
				deepest = group;
			}
		});
		return deepest;
	}

	function unbakeAllBoneRotations() {
		// Process deepest-first so nested rotations compose one level at a time
		let group;
		while ((group = getDeepestRotatedGroup())) {
			if (group.children.length === 0) {
				group.extend({ rotation: [0, 0, 0] });
			} else if (!group.name.endsWith('_rot') && canUnbakeInPlace(group)) {
				// User's own folder: move rotation onto the cubes, keep the folder.
				// Cubes share the group pivot, so the transform is identical.
				group.children.slice().forEach(cube => {
					cube.extend({ rotation: group.rotation.slice() });
				});
				group.extend({ rotation: [0, 0, 0] });
			} else {
				// Helper "_rot" bone or complex case: dissolve the group.
				// Blockbench's resolve() bakes the rotation into the children
				// via quaternions and compensates the positions.
				group.resolve(false);
			}
		}
	}

	function restoreJavaBlockItem() {
		if (Format.id === 'java_block') {
			Blockbench.showQuickMessage('Il progetto è già in formato Java Block/Item', 3000);
			return;
		}

		const rotatedGroups = Group.all.filter(g => !g.rotation.allEqual(0));

		// Without a bone rig the meshes don't carry group rotations, so
		// resolve() can't bake them: only the in-place transfer is safe.
		if (!Format.bone_rig) {
			const conflicts = rotatedGroups.filter(g => g.children.length && !canUnbakeInPlace(g));
			if (conflicts.length) {
				Blockbench.showMessageBox({
					title: 'Impossibile ripristinare automaticamente',
					message: 'Questi gruppi hanno rotazioni che non possono essere riportate sui cubi in questo formato:<br>' +
						`<b>${conflicts.map(g => g.name).join(', ')}</b><br><br>Nessuna modifica è stata fatta.`,
					buttons: ['OK']
				});
				return;
			}
		}

		Blockbench.showMessageBox({
			title: 'Ripristina Java Block/Item',
			message: (rotatedGroups.length
				? `Le rotazioni di <b>${rotatedGroups.length}</b> bone verranno riportate sui cubi, i bone "_rot" creati dal plugin verranno rimossi, `
				: 'Nessun bone con rotazione da riportare sui cubi. ') +
				'poi il progetto verrà riconvertito in <b>Java Block/Item</b>. Il modello resterà visivamente identico.<br><br>' +
				'Nota: la conversione svuota la cronologia degli annulla.',
			buttons: ['Ripristina', 'Annulla'],
			confirm: 0,
			cancel: 1
		}, button => {
			if (button !== 0) return;

			Canvas.updateAll();
			unbakeAllBoneRotations();
			Formats.java_block.convertTo();
			Canvas.updateAll();
			Blockbench.showQuickMessage('Progetto riconvertito in Java Block/Item', 3000);

			// The cubes now carry their original (illegal) rotations again:
			// offer the version bump / snapping right away.
			if (getIllegalCubes().length) {
				setTimeout(fixIllegalRotations, 50);
			}
		});
	}

	function findIllegalRotations() {
		if (freeRotationsAllowed()) {
			Blockbench.showQuickMessage('Questo progetto è impostato su Minecraft 1.21.11+: tutte le rotazioni sono già valide', 4000);
			return;
		}

		const illegal = getIllegalCubes();
		if (illegal.length === 0) {
			Blockbench.showQuickMessage('Nessuna rotazione illegale trovata', 2000);
			return;
		}

		selectCubes(illegal);

		const list = illegal
			.map(cube => `<li><b>${cube.name}</b> — rotazione [${cube.rotation.map(v => +v.toFixed(2)).join(', ')}]</li>`)
			.join('');

		new Dialog({
			id: PLUGIN_ID + '_results',
			title: `Rotazioni illegali: ${illegal.length}`,
			buttons: ['Correggi...', 'Solo seleziona'],
			lines: [
				`<p>I seguenti cubi hanno rotazioni non valide per i modelli Java
				(valide solo su un asse, con valori -45, -22.5, 0, 22.5, 45):</p>`,
				`<ul style="max-height: 300px; overflow-y: auto;">${list}</ul>`
			],
			onConfirm() {
				this.hide();
				fixIllegalRotations();
			}
		}).show();
	}

	Plugin.register(PLUGIN_ID, {
		title: 'Fix Illegal Rotations',
		author: 'Ricky',
		icon: 'rotate_right',
		description: 'Trova i cubi con rotazioni illegali per i modelli Java e le corregge in base al tipo di progetto.',
		about: 'I modelli Java accettano solo rotazioni su un singolo asse con valori -45, -22.5, 0, 22.5 o 45 ' +
			'(fino a Minecraft 1.21.10; dalla 1.21.11 le rotazioni sono libere). ' +
			'Il plugin trova i cubi che violano la regola e offre la correzione giusta per il tipo di progetto:\n' +
			'• Java Block/Item (item vanilla, es. paper con custom model data): imposta la versione del modello a 1.21.11+ ' +
			'mantenendo le rotazioni, oppure le arrotonda al valore legale più vicino per le versioni precedenti.\n' +
			'• Formati con bone rig (Generic Model, GeckoLib, ...): sposta la rotazione di ogni cubo in un bone ' +
			'con lo stesso pivot, lasciando il cubo a 0,0,0 — il modello resta visivamente identico.\n' +
			'Le azioni sono nel menu Tools e supportano l\'annulla (Ctrl+Z).',
		tags: ['Format', 'Utility'],
		version: '1.5.1',
		min_version: '4.8.0',
		variant: 'both',
		onload() {
			findAction = new Action(PLUGIN_ID + '_find', {
				name: 'Find Illegal Rotations',
				description: 'Trova e seleziona i cubi con rotazioni non valide per i modelli Java',
				icon: 'search',
				condition: () => !!Project && Cube.all.length > 0,
				click: findIllegalRotations
			});
			fixAction = new Action(PLUGIN_ID + '_fix', {
				name: 'Fix Illegal Rotations',
				description: 'Corregge le rotazioni illegali dei cubi',
				icon: 'rotate_right',
				condition: () => !!Project && Cube.all.length > 0,
				click: fixIllegalRotations
			});
			restoreAction = new Action(PLUGIN_ID + '_restore', {
				name: 'Restore Java Block/Item',
				description: 'Riporta le rotazioni dai bone ai cubi e riconverte il progetto in Java Block/Item',
				icon: 'settings_backup_restore',
				condition: () => !!Project && Format.id !== 'java_block' && !!Formats.java_block,
				click: restoreJavaBlockItem
			});
			MenuBar.addAction(findAction, 'tools');
			MenuBar.addAction(fixAction, 'tools');
			MenuBar.addAction(restoreAction, 'tools');
		},
		onunload() {
			findAction.delete();
			fixAction.delete();
			restoreAction.delete();
		}
	});
})();
