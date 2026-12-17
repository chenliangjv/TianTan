import * as THREE from '../build/three.module.js';
import { TrackballControls } from "../examples/jsm/controls/TrackballControls.js";
import { BinaryHeap } from "../build/BinaryHeap.js";
import { GLTFLoader } from '../examples/jsm/loaders/GLTFLoader.js';

let globalCamera;
let globalControls;
let global_loadingNodesNum = 0;
class Utils {
	static computeTransformedBoundingBox(box, transform) {
		let vertices = [
			new THREE.Vector3(box.min.x, box.min.y, box.min.z).applyMatrix4(transform),
			new THREE.Vector3(box.min.x, box.min.y, box.min.z).applyMatrix4(transform),
			new THREE.Vector3(box.max.x, box.min.y, box.min.z).applyMatrix4(transform),
			new THREE.Vector3(box.min.x, box.max.y, box.min.z).applyMatrix4(transform),
			new THREE.Vector3(box.min.x, box.min.y, box.max.z).applyMatrix4(transform),
			new THREE.Vector3(box.min.x, box.max.y, box.max.z).applyMatrix4(transform),
			new THREE.Vector3(box.max.x, box.max.y, box.min.z).applyMatrix4(transform),
			new THREE.Vector3(box.max.x, box.min.y, box.max.z).applyMatrix4(transform),
			new THREE.Vector3(box.max.x, box.max.y, box.max.z).applyMatrix4(transform)
		];

		let boundingBox = new THREE.Box3();
		boundingBox.setFromPoints(vertices);

		return boundingBox;
	};

	static createChildAABB(aabb, index) {
		let min = aabb.min.clone();
		let max = aabb.max.clone();
		let size = new THREE.Vector3().subVectors(max, min);

		if ((index & 0b0001) > 0) {
			min.z += size.z / 2;
		} else {
			max.z -= size.z / 2;
		}

		if ((index & 0b0010) > 0) {
			min.y += size.y / 2;
		} else {
			max.y -= size.y / 2;
		}

		if ((index & 0b0100) > 0) {
			min.x += size.x / 2;
		} else {
			max.x -= size.x / 2;
		}

		return new THREE.Box3(min, max);
	}
}

class Viewer {
	constructor(scene) {
		this.scene = scene;
		this.animationId = null;
		this.isRunning = false;
		this.render = this.render.bind(this);
	}
	render(time = performance.now()) {
		if (!this.isRunning) return;
		
		if (this.scene && typeof this.scene.render === 'function') {
			try {
				this.beforeRender?.(time);
				this.scene.render();
				if (this.scene.stats && this.scene.stats.dom) {
					// Don't update if parentNode is null or if document doesn't contain it
					if (this.scene.stats.dom.parentNode && document.contains(this.scene.stats.dom)) {
						this.scene.stats.update();
					}
				}
			} catch (e) {
				console.warn("Render aborted due to disposed context", e);
				this.stop();
				return;
			}
		}
		if (this.isRunning) {
			this.animationId = requestAnimationFrame(this.render);
		}
	}
	start() {
		if (!this.isRunning) {
			this.isRunning = true;
			this.render();
		}
	}
	stop() {
		this.isRunning = false;
		if (this.animationId !== null) {
			cancelAnimationFrame(this.animationId);
			this.animationId = null;
		}
	}
	dispose() {
		this.stop();
		
		if (this.scene) {
			try {
				if (this.scene.stats && this.scene.stats.dom && this.scene.stats.dom.parentNode) {
					if (this.scene.stats.dom.parentNode.nodeType) {
						this.scene.stats.dom.parentNode.removeChild(this.scene.stats.dom);
					}
				}
			} catch (e) {
				console.warn("Viewer dispose stats error", e);
			}
		}
		
		this.scene = null;
	}
}

class LODScene {
	constructor(elementToBindTo, drawCallEle, triangleEle, GeometriesEle, TexturesEle, fpsDom) {
		this.renderer = null;
		this.canvas = elementToBindTo;
		this.aspectRatio = this.canvas.clientWidth / this.canvas.clientHeight;
		this.viewportWidth = 0;
		this.viewportHeight = 0;
		//this._bPickModel=true;//???????????

		//this.recalcAspectRatio();

		this.scene = null;
		this.cameraDefaults = {
			posCamera: new THREE.Vector3(0, 0, 200),
			posCameraTarget: new THREE.Vector3(1000, 1000, 1000),
			near: 0.001,
			far: 100000,
			fov: 45
		};
		this.camera = null;
		this.cameraTarget = this.cameraDefaults.posCameraTarget;

		this.controls = null;
		this.inputHandler = null;

		this.models = [];
		// Backend scheduling supplies visible GLB nodes directly. Local folders still need
		// the client-side octree traversal to resolve their JSON hierarchy into GLB nodes.
		this.localLodEnabled = false;
		this.solidColorHex = 0xffffff;
		this.solidColorObj = new THREE.Color(0xffffff);
		// Applying a scene color can touch thousands of streamed meshes. Keep the
		// work on the render loop in small batches so GLTF parsing and camera input
		// are not blocked by one large synchronous traversal.
		this.colorUpdateVersion = 0;
		this.colorQueue = [];
		this.colorQueueRunning = false;

		this.stats = null;
		this.fpsDom = fpsDom;
		this.drawCallDom = drawCallEle;
		this.triangleDom = triangleEle;
		this.geometriesDom = GeometriesEle;
		this.texturesDom = TexturesEle;

	}
	initGL() {
		if (!this.canvas) return;
		this.renderer = new THREE.WebGLRenderer({
			canvas: this.canvas,
			antialias: true,
			autoClear: true,
			logarithmicDepthBuffer: false
		});
		//this.canvas.appendChild(this.renderer.domElement);
		// Keep the WebGL viewport aligned with the dark digital-twin workspace.
		let bc = new THREE.Color(0x07131f);//0x4A708B  //#fffffb
		this.renderer.setClearColor(bc);
		this.renderer.sortObjects = false;
		//this.renderer.setFaceCulling(THREE.CullFaceFront,THREE.FrontFaceDirectionCW);
		//console.log("renderer:",this.renderer);
		//console.log("threejs:",this.canvas.clientWidth ,this.canvas.clientHeight);
		this.scene = new THREE.Scene();

		this.camera = new THREE.PerspectiveCamera(
			this.cameraDefaults.fov,
			this.aspectRatio,
			this.cameraDefaults.near,
			this.cameraDefaults.far
		);
		this.resetCamera();

		this.controls = new TrackballControls(this.camera, this.renderer.domElement);
		this.controls.target = new THREE.Vector3(0, 0, 0);
		// ?????????????????????
		this.controls.zoomSpeed = 0.1;
		this.controls.minDistance = 0.5;
		this.controls.maxDistance = 1000000;
		this.ambientLight = new THREE.AmbientLight(0XFFFFFF);
		let directionalLight1 = new THREE.DirectionalLight( 0xC0C090 );
		let directionalLight2 = new THREE.DirectionalLight( 0xC0C090 );

		directionalLight1.position.set( - 100, - 50, 100 );
		directionalLight2.position.set( 100, 50, - 100 );

		this.scene.add( directionalLight1 );
		this.scene.add( directionalLight2 );
		this.scene.add( this.ambientLight );


		// The original standalone viewer supplied Stats as a global script.
		// This Vue/Vite module may not have that optional script, so performance
		// diagnostics must never prevent the renderer from initializing.
		this.stats = typeof Stats !== "undefined" ? new Stats() : null;
		this.stats?.showPanel?.(0); // 0: fps, 1: ms, 2: mb, 3+: custom
		if (this.fpsDom && this.stats?.dom) {
			try {
				this.fpsDom.appendChild(this.stats.dom);
			} catch (e) {
				console.warn("Failed to append stats", e);
			}
		}
		//console.log("canvas:",this.canvas.parent);

		/*if(this._bPickModel)
			this.inputHandler=new InputHandler(this.renderer.domElement,this.camera,this.scene);*/

		/*let axesHelper=new THREE.AxesHelper(1000);
		axesHelper.position.set(100,100,100);
		this.scene.add(axesHelper);*/
	}
	resizeDisplayGL() {
		if (!this.canvas || this.canvas.clientWidth === 0 || !this.renderer || !this.controls) return;
		const width = this.canvas.clientWidth;
		const height = this.canvas.clientHeight;
		this.controls.handleResize();
		// this.recalcAspectRatio();
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
		this.renderer.setSize(width, height, false);
		this.viewportWidth = width;
		this.viewportHeight = height;
		this.aspectRatio = width / height;

		this.renderer.toneMapping = THREE.LinearToneMapping;
		this.renderer.toneMappingExposure = 1;
		this.renderer.shadowMap.enabled = false;

		// Keep the scene lighting stable across resize/fullscreen changes.
		this.ambientLight.intensity = 1;
		this.renderer.gammaOutput = true;

		/*this.spotLight=new THREE.DirectionalLight(0xffffff);
		this.spotLight.castShadow=true;
		this.spotLight.shadowCameraVisible =true;
		this.spotLight.angle = Math.PI / 3;
		this.spotLight.intensity=0.1;
		this.scene.add(this.spotLight);*/

		this.updateCamera();
	}
	recalcAspectRatio() {
		this.aspectRatio = (this.canvas.offsetHeight === 0) ? 1 : this.canvas.offsetWidth / this.canvas.offsetHeight;
	}
	resetCamera() {
		this.camera.up.set(0, 1, 0);
		this.camera.position.copy(this.cameraDefaults.posCamera);
		this.cameraTarget.copy(this.cameraDefaults.posCameraTarget);
		this.updateCamera();
		console.log("camera:", this.camera);
	}
	updateCamera() {
		this.camera.aspect = this.aspectRatio;
		this.camera.lookAt(this.cameraTarget);
		this.camera.updateProjectionMatrix();
	}
	render() {
		if (!this.renderer || !this.camera || !this.scene) return;

		if (!this.renderer.autoClear)
			this.renderer.clear();

		if (this.canvas.clientWidth === 0 || this.canvas.clientHeight === 0) return; // Prevent render on unmounted canvas

		const width = this.canvas.clientWidth;
		const height = this.canvas.clientHeight;
		if (width !== this.viewportWidth || height !== this.viewportHeight) {
			this.controls.handleResize();
			this.renderer.setSize(width, height, false);
			this.viewportWidth = width;
			this.viewportHeight = height;
			this.camera.aspect = width / height;
			this.camera.updateProjectionMatrix();
		}

		globalControls = this.controls;
		
		// If camera position was changed externally (e.g. WSAD keys), controls needs to be updated.
		this.controls.update();
		this.processColorQueue(2.5);
		
		this.renderer.render(this.scene, this.camera);



		if (this.localLodEnabled) {
			updateModels(this.models, this.camera, this.renderer);
		}
        
        // Calculate total visible nodes and triangles from our LOD models
        let totalVisibleNodes = this.visibleModels ? this.visibleModels.length : 0;
        let totalTextures = 0;
        
        // Update DOM elements safely
        if (this.triangleDom && this.renderer && this.renderer.info && this.renderer.info.render) {
            try {
				let renderInfo = this.renderer.info.render;
                let count = renderInfo.triangles > 0 ? renderInfo.triangles : renderInfo.lines;
                this.triangleDom.textContent = count;
            } catch (e) {}
        }
        if (this.geometriesDom) {
            try { this.geometriesDom.textContent = totalVisibleNodes; } catch (e) {}
        }
		if (this.texturesDom && this.renderer && this.renderer.info && this.renderer.info.memory) {
            try { this.texturesDom.textContent = this.renderer.info.memory.textures; } catch (e) {}
        }
        
        // Remove stats update from here to prevent duplicate updates which cause DOM detached issues
        // Stats are updated in Viewer.render

	}

	updateModelColors(solidHexStr) {
		// Element Plus may return hex, rgb or rgba strings. Three.Color ignores alpha,
		// which is appropriate here because opacity is a separate material property.
		try {
			const value = typeof solidHexStr === 'string' ? solidHexStr.trim() : solidHexStr;
			const nextColor = new THREE.Color(value || 0xffffff);
			if (this.solidColorObj && this.solidColorObj.equals(nextColor)) return;
			this.solidColorObj = nextColor;
		} catch (error) {
			console.warn('Invalid entity color, keeping the previous color.', solidHexStr, error);
			if (!this.solidColorObj) this.solidColorObj = new THREE.Color(0xffffff);
		}
		this.updateMaterialDisplay();
	}

	updateMaterialDisplay() {
		if (!this.models) return;
		this.colorUpdateVersion += 1;
		const version = this.colorUpdateVersion;
		const color = this.solidColorObj ? this.solidColorObj.clone() : new THREE.Color(0xffffff);
		this.colorQueue = this.models.map(model => ({ model, stack: [model], color, version }));
	}

	processColorQueue(budgetMs = 2) {
		if (!this.colorQueue.length) return;
		const start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
		while (this.colorQueue.length) {
			const task = this.colorQueue[0];
			if (task.version !== this.colorUpdateVersion) {
				this.colorQueue.shift();
				continue;
			}
			const child = task.stack.pop();
			if (!child) {
				this.colorQueue.shift();
				continue;
			}
			if (child.isMesh && child.material) {
				const materials = Array.isArray(child.material) ? child.material : [child.material];
				materials.forEach(mat => {
					mat.userData = mat.userData || {};
					if (mat.userData.originalMap === undefined) mat.userData.originalMap = mat.map;
					if (mat.map !== mat.userData.originalMap) {
						mat.map = mat.userData.originalMap;
						mat.needsUpdate = true;
					}
					mat.color.copy(task.color);
				});
			}
			if (child.children && child.children.length) {
				for (let i = child.children.length - 1; i >= 0; i -= 1) task.stack.push(child.children[i]);
			}
			const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
			if (now - start >= budgetMs) break;
		}
	}

	queueModelColor(model) {
		if (!model || !this.solidColorObj) return;
		this.colorQueue.push({ model, stack: [model], color: this.solidColorObj.clone(), version: this.colorUpdateVersion });
	}

	dropModelColor(model) {
		if (!model || !this.colorQueue.length) return;
		this.colorQueue = this.colorQueue.filter(task => task.model !== model);
	}

	toggleBoundingBox(visible) {
		if (this.models) {
			this.models.forEach(model => {
				model.showBoundingBox = visible;
				model.traverse((child) => {
					if (child instanceof Box3Helper) {
						// Only show if the parent sceneNode is visible
						child.visible = visible && child.parent && child.parent.visible;
						
						// Make sure matrix is identity when showing so we don't get double transforms
						if (visible) {
							child.matrix.identity();
						}
					}
				});
			});
		}
		return visible;
	}

	rotateModels(angle) {
		if (this.models) {
			this.models.forEach(model => {
				// Rotate around the X axis to stand it up or lay it down
				// Use rotateX for pitch rotation
				model.rotateX(angle);
				model.updateMatrixWorld(true);
				
				// Ensure Box3Helpers update their display matrix immediately
				model.traverse((child) => {
					if (child instanceof Box3Helper) {
						// DO NOT copy model.matrixWorld here anymore.
						// Because child is already a child of sceneNode which is a child of model.
						// If we set matrixWorld here, we apply the rotation twice!
						child.matrix.identity(); 
						
						// Ensure visibility is restored after rotation if switch is on
						if (model.showBoundingBox) {
							child.visible = true;
						}
					}
				});
                
                // Clear the cached bounding box calculations to force re-computation on next align
                model.traverse((child) => {
                    if (child.isMesh && child.geometry) {
                        if (child.geometry.boundingBox) child.geometry.boundingBox = null;
                        if (child.geometry.boundingSphere) child.geometry.boundingSphere = null;
                    }
                });
			});
		}
	}

	clearModels() {
		if (!this.models) return;
		this.colorUpdateVersion += 1;
		this.colorQueue = [];
		for (let i = 0; i < this.models.length; i++) {
			let model = this.models[i];
			if (this.scene) this.scene.remove(model);
			// Basic cleanup
			model.traverse((child) => {
				if (child.isMesh) {
					if (child.geometry) child.geometry.dispose();
					if (child.material) {
						if (Array.isArray(child.material)) {
							child.material.forEach(m => {
								if (m.map) m.map.dispose();
								m.dispose();
							});
						} else {
							if (child.material.map) child.material.map.dispose();
							child.material.dispose();
						}
					}
				}
			});
		}
		this.models = [];

		// Reset UI counters
		if (this.triangleDom) { try { this.triangleDom.textContent = "0"; } catch (e) {} }
		if (this.geometriesDom) { try { this.geometriesDom.textContent = "0"; } catch (e) {} }
		if (this.texturesDom) { try { this.texturesDom.textContent = "0"; } catch (e) {} }
		
		// Optional: Reset camera to default position if desired
		// this.resetCamera(); 
	}

	alignView(viewType) {
		if (!this.camera || !this.models || this.models.length === 0) return false;

		const box = new THREE.Box3();
		let hasVisibleModels = false;

		// Compute bounding box for the LOD scene root models
		if (this.models) {
			this.models.forEach((model, index) => {
				console.log(`Analyzing model ${index}:`, model);
				if (model.visible !== false) {
					// Compute exact bounding box from actual visual meshes (ignore Box3Helpers)
					let exactBox = new THREE.Box3();
					model.traverse((child) => {
						if (child.isMesh && child.geometry) {
							if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
							let childBox = child.geometry.boundingBox.clone();
							childBox.applyMatrix4(child.matrixWorld);
							exactBox.union(childBox);
						}
					});

					if (!exactBox.isEmpty()) {
						box.union(exactBox);
						hasVisibleModels = true;
						console.log("Using exact mesh bounding box:", exactBox);
					} else {
						// Fallback if no meshes are loaded yet
						if (typeof model.getBoundingBox === 'function') {
							let localBox = model.getBoundingBox().clone();
							localBox.applyMatrix4(model.matrixWorld);
							box.union(localBox);
							hasVisibleModels = true;
							console.log("Fallback model.getBoundingBox():", localBox);
						}
					}
				}
			});
		}

		console.log("Final Computed Combined Box:", box);
		if (!hasVisibleModels || box.isEmpty()) {
			console.warn("No visible models or box is empty!");
			return false;
		}

		const center = new THREE.Vector3();
		box.getCenter(center);
		const size = new THREE.Vector3();
		box.getSize(size);
		const maxDim = Math.max(size.x, size.y, size.z);

		const fitHeightDistance = maxDim / (2 * Math.atan(Math.PI * this.camera.fov / 360));
		const fitWidthDistance = fitHeightDistance / this.camera.aspect;
		const distance = 1.2 * Math.max(fitHeightDistance, fitWidthDistance);

		const direction = new THREE.Vector3();

		// Adjust orientation based on viewType
		switch (viewType) {
			case 'front':  
				direction.set(0, 0, 1); 
				this.camera.up.set(0, 1, 0);
				break;
			case 'back':   
				direction.set(0, 0, -1); 
				this.camera.up.set(0, 1, 0);
				break;
			case 'left':   
				direction.set(-1, 0, 0); 
				this.camera.up.set(0, 1, 0);
				break;
			case 'right':  
				direction.set(1, 0, 0); 
				this.camera.up.set(0, 1, 0);
				break;
			case 'top':    
				direction.set(0, 1, 0); 
				this.camera.up.set(0, 0, -1);
				break;
			case 'bottom': 
				direction.set(0, -1, 0); 
				this.camera.up.set(0, 0, 1);
				break;
		}

		const offset = direction.multiplyScalar(distance);
		
		this.camera.position.copy(center).add(offset);
		this.camera.lookAt(center);
        
        if (this.cameraTarget) {
            this.cameraTarget.copy(center);
        }

		if (this.controls) {
			this.controls.target.copy(center);
			this.controls.update();
		} else if (typeof globalControls !== 'undefined' && globalControls) {
			globalControls.target.copy(center);
			globalControls.update();
		}

		return true;
	}

	dispose() {
		try {
			this.clearModels();
		} catch (e) { console.warn("clearModels error", e); }
		
		if (this.renderer) {
			try {
				this.renderer.setAnimationLoop(null); // stop internal loop if any
				this.renderer.dispose();
				this.renderer.domElement = null; // Detach dom element
			} catch (e) { console.warn("renderer dispose error", e); }
			this.renderer = null;
		}
		if (this.controls) {
			try {
				this.controls.dispose();
			} catch (e) { console.warn("controls dispose error", e); }
			this.controls = null;
		}
		if (this.stats && this.stats.dom) {
			try {
				if (this.fpsDom && this.fpsDom.contains(this.stats.dom)) {
					this.fpsDom.removeChild(this.stats.dom);
				} else if (this.stats.dom && this.stats.dom.parentNode) {
					if (this.stats.dom.parentNode.nodeType) {
						this.stats.dom.parentNode.removeChild(this.stats.dom);
					}
				}
			} catch(e) { console.warn("stats dispose error", e); }
			// Also clear document body if it got appended there somehow
			try {
				if (document.body.contains(this.stats.dom)) {
					document.body.removeChild(this.stats.dom);
				}
			} catch(e) {}
			this.stats = null;
		}
		
		// Detach DOM elements so they don't cause errors if accessed after dispose
		this.triangleDom = null;
		this.geometriesDom = null;
		this.texturesDom = null;
		this.fpsDom = null;

		// Ensure scene and camera are cleared
		if (this.scene) {
			try {
				if (typeof this.scene.clear === 'function') {
					this.scene.clear();
				} else {
					// Safe fallback for older Three.js versions without infinite loop
					if (this.scene.children) {
						let children = [...this.scene.children];
						for (let i = 0; i < children.length; i++) {
							this.scene.remove(children[i]);
						}
					}
				}
			} catch (e) { console.warn("scene clear error", e); }
			this.scene = null;
		}
		this.camera = null;
		this.canvas = null; // Detach canvas
	}

	addModel(model) {
		try {
			this.models.push(model);
			//console.log("add----:",model);
			this.scene.add(model);//???????????????
			
			// Always try to compute a bounding box for proper initial viewing
			let box = null;
			if (typeof model.getBoundingBox === 'function') {
				box = model.getBoundingBox();
			} else {
				box = new THREE.Box3();
				box.setFromObject(model);
			}

			// Set initial camera view only for the first model added
			if (this.models.length === 1 && !box.isEmpty()) {
				let sphere = box.getBoundingSphere(new THREE.Sphere());
				this.cameraTarget.copy(sphere.center);
				let fov = (this.camera.fov * Math.PI) / 180;
				let dist = sphere.radius / Math.sin(fov / 2);
				
				// Make sure distance is reasonable, not too close
				dist = Math.max(dist, 10);
				
				// 正视图方向：从 +Z 方向观察（与 ModelLOD.vue recenterCamera 一致）
				this.camera.position.set(sphere.center.x, sphere.center.y, sphere.center.z + dist * 1.5);
				this.controls.target.copy(this.cameraTarget);

				// ????????/?????????????
				this.camera.near = Math.max(0.1, dist * 0.001);
				this.camera.far = Math.max(100000, dist * 100);
				this.camera.updateProjectionMatrix();

				// ????????/?????????????
			this.controls.minDistance = 0.1;
			this.controls.maxDistance = Math.max(dist * 200, 1000000);

			// ???阻尼和灵敏度
			this.controls.zoomSpeed = 0.3;
			this.controls.rotateSpeed = 0.5;
			this.controls.panSpeed = 0.4;

			// controls.update() 已经调用 camera.lookAt(target)，无需再调 updateCamera()
			this.controls.update();
				// updateModels(this.models, this.camera, this.renderer); // disabled for backend mode
			}
		}
		catch (e) {
			console.error(new Error(`failed to add model to scene??`));
		}
	}
}
class modelLod {
	constructor() { 
		this.baseUrl = '';
		this.backendDriven = true; // Use backend for scheduling
		this.loadingNodes = new Set();
		this.pendingNodes = new Set();
		this.nodeModels = new Map();
		this.desiredNodes = new Set();
		this.requiredNodes = new Set();
		this.rootNodeIds = new Set();
		this.failedNodes = new Map();
		this.backendBoundingBoxes = new Map();
		this.unloadCandidates = new Map();
		this.unloadGraceMs = 650;
		this.pendingRequiredAncestors = new Set();
		this.showBoundingBox = false;
		this.maxConcurrentLoads = 4;
		this.bootstrapRoots = true;
		this.loadGeneration = 0;
	}

	setBaseUrl(url) {
		this.baseUrl = url;
	}

	setRootNodeIds(rootIds) {
		this.rootNodeIds = new Set((rootIds || []).filter(Boolean).map(String));
		this.bootstrapRoots = true;
	}

	resetBackendState() {
		this.loadGeneration += 1;
		this.loadingNodes = new Set();
		this.pendingNodes.clear();
		for (const [nodeId, helper] of this.backendBoundingBoxes) {
			if (helper.parent) helper.parent.remove(helper);
			if (helper.geometry) helper.geometry.dispose();
			if (helper.material) helper.material.dispose();
		}
		this.backendBoundingBoxes.clear();
		this.nodeModels.clear();
		this.desiredNodes.clear();
		this.requiredNodes.clear();
		this.failedNodes.clear();
		this.unloadCandidates.clear();
		this.pendingRequiredAncestors.clear();
		this.bootstrapRoots = true;
	}

	getParentId(nodeId) {
		const id = String(nodeId || '');
		if (this.rootNodeIds.has(id)) return null;
		const separator = id.indexOf('_');
		if (separator < 1) return null;
		const octreeId = id.slice(0, separator);
		const nodeCode = id.slice(separator + 1);
		if (!/^\d+$/.test(octreeId) || !nodeCode) return null;
		// Child node codes are numeric paths (1, 17, 177). A named root such as
		// "天坛_d2_root_5" is stored separately and is the parent of code "1".
		if (/^\d+$/.test(nodeCode) && nodeCode.length > 1) {
			return `${octreeId}_${nodeCode.slice(0, -1)}`;
		}
		return [...this.rootNodeIds].find(root => root.startsWith(`${octreeId}_`)) || null;
	}

	isAncestor(ancestorId, nodeId) {
		let parent = this.getParentId(nodeId);
		while (parent) {
			if (parent === ancestorId) return true;
			parent = this.getParentId(parent);
		}
		return false;
	}

	getNodeDepth(nodeId) {
		const id = String(nodeId || '');
		if (this.rootNodeIds.has(id)) return 0;
		const separator = id.indexOf('_');
		return separator < 0 ? 0 : id.length - separator - 1;
	}

	refreshRequiredNodes() {
		const required = new Set();
		const addWithAncestors = (nodeId) => {
			let current = String(nodeId);
			while (current) {
				required.add(current);
				current = this.getParentId(current);
			}
		};
		this.desiredNodes.forEach(addWithAncestors);
		if (this.bootstrapRoots) this.rootNodeIds.forEach(addWithAncestors);

		this.requiredNodes = required;
		for (const nodeId of [...this.pendingNodes]) {
			if (!required.has(nodeId)) this.pendingNodes.delete(nodeId);
		}
		for (const nodeId of required) {
			if (!this.nodeModels.has(nodeId) && !this.loadingNodes.has(nodeId) && !this.failedNodes.has(nodeId)) {
				this.pendingNodes.add(nodeId);
			}
		}
		for (const nodeId of this.failedNodes.keys()) {
			if (!required.has(nodeId)) this.failedNodes.delete(nodeId);
		}
		this.pendingRequiredAncestors.clear();
		for (const nodeId of required) {
			if (this.nodeModels.has(nodeId)) continue;
			let ancestor = this.getParentId(nodeId);
			while (ancestor) {
				this.pendingRequiredAncestors.add(ancestor);
				ancestor = this.getParentId(ancestor);
			}
		}
	}

	_disposeModel(model) {
		if (!model) return;
		model.traverse(child => {
			if (!child.isMesh) return;
			if (child.geometry) child.geometry.dispose();
			if (child.material) {
				const materials = Array.isArray(child.material) ? child.material : [child.material];
				materials.forEach(material => {
					if (material.map) material.map.dispose();
					material.dispose();
				});
			}
		});
	}

	_unloadNode(nodeId, scene) {
		const model = this.nodeModels.get(nodeId);
		if (!model) return;
		scene?.dropModelColor?.(model);
		const helper = this.backendBoundingBoxes.get(nodeId);
		if (helper) {
			if (helper.parent) helper.parent.remove(helper);
			if (helper.geometry) helper.geometry.dispose();
			if (helper.material) helper.material.dispose();
			this.backendBoundingBoxes.delete(nodeId);
		}
		if (scene?.scene) scene.scene.remove(model);
		if (scene?.models) {
			const modelIndex = scene.models.indexOf(model);
			if (modelIndex >= 0) scene.models.splice(modelIndex, 1);
		}
		if (scene?.visibleModels) {
			const visibleIndex = scene.visibleModels.indexOf(model);
			if (visibleIndex >= 0) scene.visibleModels.splice(visibleIndex, 1);
		}
		this._disposeModel(model);
		this.nodeModels.delete(nodeId);
	}

	canUnload(nodeId) {
		if (this.desiredNodes.has(nodeId)) return false;
		if (this.bootstrapRoots && this.rootNodeIds.has(nodeId)) return false;
		let ancestor = this.getParentId(nodeId);
		while (ancestor) {
			if (this.requiredNodes.has(ancestor) && !this.nodeModels.has(ancestor)) return false;
			ancestor = this.getParentId(ancestor);
		}
		if (this.pendingRequiredAncestors.has(nodeId)) return false;
		return true;
	}

	_reconcileUnload(scene) {
		const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
		for (const nodeId of [...this.nodeModels.keys()]) {
			if (!this.canUnload(nodeId)) {
				this.unloadCandidates.delete(nodeId);
				continue;
			}
			const firstUnusedAt = this.unloadCandidates.get(nodeId);
			if (firstUnusedAt === undefined) {
				this.unloadCandidates.set(nodeId, now);
				continue;
			}
			if (now - firstUnusedAt >= this.unloadGraceMs) {
				this.unloadCandidates.delete(nodeId);
				this._unloadNode(nodeId, scene);
			}
		}
		for (const nodeId of this.unloadCandidates.keys()) {
			if (!this.nodeModels.has(nodeId)) this.unloadCandidates.delete(nodeId);
		}
	}

	_pumpLoads(scene) {
		if (!scene || !this.baseUrl) return;
		const available = this.maxConcurrentLoads - this.loadingNodes.size;
		if (available <= 0) return;
		const candidates = [...this.pendingNodes]
			.filter(nodeId => this.requiredNodes.has(nodeId))
			.sort((a, b) => {
				const rootPriority = (this.rootNodeIds.has(a) ? 0 : 1) - (this.rootNodeIds.has(b) ? 0 : 1);
				return rootPriority || this.getNodeDepth(a) - this.getNodeDepth(b);
			});
		let started = 0;
		for (const nodeId of candidates) {
			if (started >= available) break;
			this.pendingNodes.delete(nodeId);
			this.loadingNodes.add(nodeId);
			this._startNodeLoad(nodeId, scene, this.loadGeneration);
			started += 1;
		}
	}

	_startNodeLoad(nodeId, scene, generation) {
		const separator = String(nodeId).indexOf('_');
		const octreeId = String(nodeId).slice(0, separator);
		const nodeCode = String(nodeId).slice(separator + 1);
		const url = `${this.baseUrl}${octreeId}/${nodeCode}/${nodeCode}.glb`;
		if (!this.glbLoader) this.glbLoader = new GLTFLoader();
		const finish = () => {
			if (generation !== this.loadGeneration) return false;
			this.loadingNodes.delete(nodeId);
			return true;
		};
		this.glbLoader.load(url, nodeCode, glb => {
			const model = glb?.scene;
			if (generation !== this.loadGeneration) {
				this._disposeModel(model);
				return;
			}
			if (!model) {
				finish();
				this._pumpLoads(scene);
				return;
			}
			model.name = nodeId;
			if (typeof model.getBoundingBox !== 'function') {
				model.getBoundingBox = function() {
					const box = new THREE.Box3();
					box.setFromObject(this);
					return box;
				};
			}
			if (this.nodeModels.has(nodeId)) this._disposeModel(model);
			else {
				this.nodeModels.set(nodeId, model);
				if (!scene.models.includes(model)) scene.addModel(model);
				if (!scene.visibleModels.includes(model)) scene.visibleModels.push(model);
				this._createBackendBoundingBox(nodeId, model, scene);
				// Do not walk a large streamed GLB in the network callback. Queue the
				// tinting work for the render loop so camera input and LOD scheduling
				// remain responsive while the node is added.
				if (typeof scene.queueModelColor === 'function') scene.queueModelColor(model);
			}
			finish();
			if (this.bootstrapRoots && [...this.rootNodeIds].every(rootId => this.nodeModels.has(rootId))) {
				this.bootstrapRoots = false;
			}
			this.refreshRequiredNodes();
			this._pumpLoads(scene);
			this._reconcileUnload(scene);
		}, undefined, error => {
			if (generation !== this.loadGeneration || !finish()) return;
			this.failedNodes.set(nodeId, Date.now());
			this.refreshRequiredNodes();
			console.error('[LOD] 后端节点加载失败:', url, error);
			setTimeout(() => {
				if (generation !== this.loadGeneration || !this.requiredNodes.has(nodeId)) return;
				this.failedNodes.delete(nodeId);
				this.pendingNodes.add(nodeId);
				this._pumpLoads(scene);
			}, 1200);
		});
	}

	_createBackendBoundingBox(nodeId, model, scene) {
		if (!this.showBoundingBox || !model || this.backendBoundingBoxes.has(nodeId)) return;
		model.updateMatrixWorld(true);
		const box = new THREE.Box3();
		const inverseRoot = new THREE.Matrix4().getInverse(model.matrixWorld);
		model.traverse(child => {
			if (!child.isMesh || !child.geometry) return;
			if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
			if (!child.geometry.boundingBox) return;
			const childToRoot = new THREE.Matrix4().multiplyMatrices(inverseRoot, child.matrixWorld);
			box.union(child.geometry.boundingBox.clone().applyMatrix4(childToRoot));
		});
		if (box.isEmpty()) return;
		const helper = new Box3Helper(box, 0xf2b35b);
		helper.name = `${nodeId}-bounding-box`;
		helper.matrixAutoUpdate = false;
		helper.matrix.identity();
		helper.visible = this.showBoundingBox === true;
		model.add(helper);
		this.backendBoundingBoxes.set(nodeId, helper);
	}

	setBoundingBoxVisible(visible, scene) {
		this.showBoundingBox = Boolean(visible);
		for (const helper of this.backendBoundingBoxes.values()) helper.visible = this.showBoundingBox;
		if (this.showBoundingBox && scene) {
			for (const [nodeId, model] of this.nodeModels) this._createBackendBoundingBox(nodeId, model, scene);
		}
	}

	updateVisibleNodesFromBackend(visibleNodes, scene) {
		if (!scene || !Array.isArray(visibleNodes)) return;
		if (!scene.visibleModels) scene.visibleModels = [];
		if (!(this.loadingNodes instanceof Set)) this.loadingNodes = new Set(this.loadingNodes || []);
		const normalizedNodes = visibleNodes.map(String).filter(nodeId => {
			return /^\d+_.+$/.test(nodeId);
		});
		this.desiredNodes = new Set(normalizedNodes);
		for (const nodeId of this.desiredNodes) this.unloadCandidates.delete(nodeId);
		this.refreshRequiredNodes();
		this._pumpLoads(scene);
		this._reconcileUnload(scene);
	}

	// ???????????????????????????????JSON?????????????????????
	load(dirName, rootJsonName, scene, callback) {//???????
		try {
            // Remove leading slash if present, as dirName from relative path usually doesn't start with /
            // But if we are concatenating, we need to be careful.
            // In local loading: dirName is "smd/" or "xzdx/LOD/xzdx/root/"
            // rootJsonName is "1"
            // url becomes "smd/1.json"
            
			let url = dirName + rootJsonName + ".json";// 1. ??????JSON?????URL
			
			// Check for local file map
			if (window.LOD_FILE_MAP && window.LOD_FILE_MAP.has(url)) {
				url = window.LOD_FILE_MAP.get(url);
			} else if (window.LOD_FILE_MAP) {
                // Try adding a leading slash or checking variations if exact match fails
                // Sometimes paths might be stored with/without leading slash
                // But let's assume exact match for now based on handleFolderSelect normalization
                console.warn("File not found in local map:", url);
            }

			// 2. ????XMLHttpRequest???????GET????
			let xhr = new XMLHttpRequest();// ????AJAX???????
			// ???????????GET??URL????????true??
			xhr.open('GET', url, true);//???????????JSON???
			// 3. ?????????????????????
			xhr.onreadystatechange = function () {
				// ????????????????????readyState=4?????????????
				if (xhr.readyState === 4) {
					if (xhr.status === 200 || xhr.status === 0) {
						let modelJson = JSON.parse(xhr.responseText);// ?????????JSON????
						//console.log(modelJson);
						// 4. ????JSON??????????????????
						// ??????D??????????????JSON????????
						//????load->createNodebyJsonInfo
						createNodebyJsonInfo(modelJson, function (modelOctGeo) {
							// ??????????????
							let nodes = {};
							// ??????????????????????????
							let tempChildren = modelJson.children;
							// ---------------------- ???????1?????? ----------------------
							//????????--1.obj
							{
								// ????????????ModelOctreeGeometryNode??????????
								// ????load->createNodebyJsonInfo->ModelOctreeGeometryNode
								let root = new ModelOctreeGeometryNode(
									modelOctGeo.name.toString(),// ???????
									modelOctGeo, // ?????????
									modelOctGeo.boundingBox,// ??????????
									scene,// ????????
									dirName,// ?????
									rootJsonName.length// ??????????????????????????????
								);
								root.level = 1;// ???????1
								// ?????????????childrenNum???????
								root.hasChildren = modelOctGeo.childrenNum > 0;

								//????
								// ?????????????????????????????????????????"root_1.obj"???????????????
								let tempPath = '';
								let tempName = root.name;
								let num = tempName.length;
								for (let i = 0; i < num; i++) {
									tempName = tempName.substr(0, tempName.length - 1);// ?????????????
									tempPath = '/' + tempName + tempPath;// ???????
								}

								// ?????????????????????dirName + "root_1.obj"??
								root.moGeometry.url = dirName + root.name;
								//console.log("tempPath:", root.moGeometry.url);

								// ?????????modelOctGeo????
								modelOctGeo.root = root;
								//modelOctGeo.root.loadModel();
								//root.loadModel();
								//root.root=root;
								//scene.addModel(root);

								// ??????????nodes??????????????
								nodes[modelOctGeo.name] = root;

								// ???????????????????
								for (let i = 0; i < tempChildren.length; i++) {
									// ?????????????
									createNodebyJsonInfo(tempChildren[i], function (modelGeo) {
										// ?????????????????????????
										let node = new ModelOctreeGeometryNode(
											modelGeo.name.toString(),// ????????
											modelGeo,// ??????????
											modelGeo.boundingBox,// ?????????
											scene,// ????????
											dirName,// ?????
											rootJsonName.length// ???????????
										);
										//console.log("name:",modelGeo.name.toString());
										// ????????????????????
										node.level = modelGeo.name.toString().length;
										//console.log("level:",node.level);
										// ??????????????????childrenNum?????????????
										root.hasChildren = modelGeo.childrenNum > 0;
										root.addChild(node);// ???????????????????????????
										//nodes[modelGeo.name]=root;
									})
								}
							}
							// ????????????modelOctGeo.nodes
							modelOctGeo.nodes = nodes;
							// ????modelOctGeo??????????
							if (modelOctGeo) {
								let model = new modelOctree(modelOctGeo);
								//scene.addModel(model);
								callback(model);// ??????????????????????
							}
							else {
								// ??????????????????
								console.error(new Error(`failed to load model from URL: ${url}`));
							}

						});
					} else {
						callback(null);
					}
				}
			};
			xhr.send(null);// ????HTTP?????????????
		}
		catch (e) {
			// ??????????????????????????????
			console.log("loading failed: '" + url + "'");
			console.log(e);
			callback();// ???????????????????????????????
		}
	}
}

function callback(node) {

}

class ModelTreeNode {

	constructor() {
		this.needsTransformUpdate = true;
	}

	getChildren() {
		throw new Error('override function');
	}

	getBoundingBox() {
		throw new Error('override function');
	}

	isLoaded() {
		throw new Error('override function');
	}

	isGeometryNode() {
		throw new Error('override function');
	}

	isTreeNode() {
		throw new Error('override function');
	}

	getLevel() {
		throw new Error('override function');
	}

	getBoundingSphere() {
		throw new Error('override function');
	}
	getInfactBoundingSphere() {
		throw new Error('override function');
	}
}

class Box3Helper extends THREE.LineSegments {
	constructor(box, color) {
		if (color === undefined) color = 0xffff00;

		let indices = new Uint16Array([0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7]);
		let positions = new Float32Array([
			box.min.x, box.min.y, box.min.z,
			box.max.x, box.min.y, box.min.z,
			box.max.x, box.min.y, box.max.z,
			box.min.x, box.min.y, box.max.z,
			box.min.x, box.max.y, box.min.z,
			box.max.x, box.max.y, box.min.z,
			box.max.x, box.max.y, box.max.z,
			box.min.x, box.max.y, box.max.z
		]);

		let geometry = new THREE.BufferGeometry();
		geometry.setIndex(new THREE.BufferAttribute(indices, 1));
		geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

		let material = new THREE.LineBasicMaterial({ color: color });

		super(geometry, material);
	}
}
/**
 *??????????--??????????
 *
 */
class ModelOctreeGeometryNode extends ModelTreeNode {
	constructor(name, modelOctGeometry, boundingBox, scene, dirName, rootNameLength) {
		super();
		this.id = ModelOctreeGeometryNode.IDCount++;
		this.name = name;
		this.index = parseInt(name.charAt(name.length - 1));
		this.moGeometry = modelOctGeometry;
		this.geometry = null;
		this.boxHelper = null;
		this.boundingBox = boundingBox;
		this.boundingSphere = boundingBox.getBoundingSphere(new THREE.Sphere());//
		this.infactBoundingSphere = modelOctGeometry.boundingSphere;
		this.children = {};
		this.level = name.length;
		this.loaded = false;
		this.oneTimeDisposeHandlers = [];
		this.parent = null;
		this.scene = scene;
		this.boolLoadMtl = false;
		this.dirName = dirName;
		this.rootNameLength = rootNameLength;
		this.isLoad = false;
	}

	isGeometryNode() {
		return true;
	}

	getLevel() {
		return this.level;
	}

	isTreeNode() {
		return false;
	}

	isLoaded() {
		return this.loaded;
	}

	getBoundingSphere() {
		return this.boundingSphere;
	}
	getInfactBoundingSphere() {
		return this.infactBoundingSphere;
	}

	getBoundingBox() {
		let min = this.boundingBox.min.clone();
		let max = this.boundingBox.max.clone();
		max.add(this.moGeometry.offset);
		min.add(this.moGeometry.offset);
		let box = new THREE.Box3(min, max);
		return box;
	}

	getChildren() {
		let children = [];
		for (let i = 0; i < 8; i++) {
			if (this.children[i]) {
				children.push(this.children[i]);
			}
		}
		return children;
	}

	addChild(child) {
		this.children[child.index] = child;
		child.parent = this;
	}
	loadModel() {
		let scope = this;
		/*let objPath=scope.moGeometry.url+".obj";
		let mtlPath=scope.moGeometry.url+".mtl";*/
		let glbPath = scope.moGeometry.url + ".glb";
		
		if (window.LOD_FILE_MAP && window.LOD_FILE_MAP.has(glbPath)) {
			glbPath = window.LOD_FILE_MAP.get(glbPath);
		} else if (window.LOD_FILE_MAP) {
            // Try to find obj/mtl if glb is missing
            let objPath = scope.moGeometry.url + ".obj";
            if (window.LOD_FILE_MAP.has(objPath)) {
                // If we have OBJ but this loader only supports GLB, we might have an issue.
                // The current code only uses GLTFLoader.
                console.warn("Found OBJ but loader expects GLB for:", glbPath);
            } else {
                console.warn("Model file not found in local map:", glbPath);
            }
        }
		
		//console.log(glbPath);

		let callbackOnLoad = function (object3d) {
			//?????????????????
			scope.geometry = object3d;
			scope.loaded = true;
			scope.loading = false;
		};

		/**
		 * glb???????
		 */
		scope.moGeometry.glbLoader.load(glbPath, this.name,
			(glb) => {
				scope.geometry = glb.scene;
				
				// ??????????????? Mesh??? Mesh ?????0?
				let hasContent = false;
					scope.geometry.traverse(function(child) {
					if (child.isMesh) {
						if (child.geometry && child.geometry.attributes.position && child.geometry.attributes.position.count > 0) {
							hasContent = true;
						}
					}
				});
				if (scope.scene && typeof scope.scene.queueModelColor === 'function') {
					scope.scene.queueModelColor(scope.geometry);
				}
				
				if (hasContent) {
					scope.loaded = true;
				} else {
					// ????????????????????????
					// console.warn("Loaded empty GLB model:", glbPath);
					scope.loaded = false; // ?????????? updateVisibility ????????
					scope.isEmpty = true; // ????
				}
				
				scope.loading = false;

			},
			(xhr) => {

			},
			(err) => {

			}
		);
	}

	loadHierachyThenModel(_bLoadModel) {
		try {
			let curNode = this;

			if (_bLoadModel)
				curNode.loadModel();//????????obj
			else {
				let dirName = this.dirName;
				let rootNameLength = this.rootNameLength;
				let tempPath = '';
				let tempName = curNode.name;
				//console.log("tempName:",tempName);
				//console.log("dirName:",dirName);
				let num = tempName.length;
				let iStart = parseInt(rootNameLength);
				for (let i = iStart; i < num; i++) {
					tempName = tempName.substr(0, tempName.length - 1);
					if (tempName.length === rootNameLength) {
						tempPath = '/' + tempPath;
						break;
					}
					tempPath = '/' + tempName + tempPath;

				}
				//console.log("tempPath:",tempPath);
				if (tempPath === '')
					curNode.moGeometry.url = dirName + '/' + curNode.name;
				else
					curNode.moGeometry.url = dirName + tempPath + '/' + curNode.name + '/' + curNode.name;
				
                // Fix: remove double slashes which might cause map lookup failure
                curNode.moGeometry.url = curNode.moGeometry.url.replace(/\/+/g, '/');
                
                let jsonPath = curNode.moGeometry.url + ".json";
				
				if (window.LOD_FILE_MAP && window.LOD_FILE_MAP.has(jsonPath)) {
					jsonPath = window.LOD_FILE_MAP.get(jsonPath);
				} else if (window.LOD_FILE_MAP) {
                    console.warn("Child JSON not found in local map:", jsonPath);
                }

				let xhr = new XMLHttpRequest();

				xhr.open('GET', jsonPath, true);//???????????JSON???
				let __tLoadStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
				xhr.onreadystatechange = function () {
					if (xhr.readyState === 4 && (xhr.status === 200 || xhr.status === 0)) {
						let __tLoadEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
						let __tParseStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
						let modelJson = JSON.parse(xhr.responseText);
						let __tParseEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
						if (window.addNodeLoadTime) {
							let identifier = curNode.name;
							if (curNode.name === '1') {
								let urlParts = curNode.moGeometry.url.split('/');
								let validParts = urlParts.filter(p => p && p.trim() !== '');
								if (validParts.length >= 3) {
									let parentDir = validParts[validParts.length - 3];
									let match = parentDir.match(/(\d+)$/);
									if (match) identifier = match[1] + "-1"; 
									else identifier = parentDir + "-1";
								}
							}
							
							let loadTime = __tLoadEnd - __tLoadStart;
							let parseTime = __tParseEnd - __tParseStart;
							window.addNodeLoadTime(identifier, loadTime, parseTime);
						}
						let tempChildren = modelJson.children;
						for (let i = 0; i < tempChildren.length; i++) {
							createNodebyJsonInfo(tempChildren[i], function (modelGeo) {
								//let boundingBox = Utils.createChildAABB(parentNode.boundingBox, index);
								let node = new ModelOctreeGeometryNode(
									modelGeo.name.toString(),
									modelGeo,
									modelGeo.boundingBox,
									curNode.scene,
									dirName,
									rootNameLength
								);
								node.level = modelGeo.name.length;
								node.hasChildren = modelGeo.childrenNum > 0;
								// ???? JSON ?? childrenNum????????????
								node.childrenNum = modelGeo.childrenNum; 
								curNode.addChild(node);
								//nodes[name] = node;
							})
						}
						curNode.loadModel();//????????obj
					}
				};
				xhr.send(null);
			}
		}
		catch (e) {
			console.log("loading failed: '" + url + "'");
			console.log(e);
		}
	}
	dispose() {
		if (this.geometry/* && this.parent != null*/) {
			//console.log("geometry:",this.geometry);
			//this.geometry.dispose();
			this.geometry = null;
			this.loaded = false;

			// this.dispatchEvent( { type: 'dispose' } );
			for (let i = 0; i < this.oneTimeDisposeHandlers.length; i++) {
				let handler = this.oneTimeDisposeHandlers[i];
				handler();
			}
			this.oneTimeDisposeHandlers = [];
		}
	}
}
ModelOctreeGeometryNode.IDCount = 0;

/**
 *??????????--????????????
 *
 */
class ModelOctreeNode extends ModelTreeNode {
	constructor() {
		super();
		this.children = {};
		this.sceneNode = [];
		this.octree = null;
		this.childrenVisible = false;
		this.boxHelper = {};
	}
	isLoaded() {
		// ??????? isEmpty?????????????????? loaded
		if (this.geometryNode && this.geometryNode.isEmpty) {
			return false;
		}
		// ?? geometryNode ??? loadModel ???loaded=false?????? true
		if (this.geometryNode && this.geometryNode.loaded === false) {
			return false;
		}
		return true;
	}
	isTreeNode() {
		return true;
	}
	isGeometryNode() {
		return false;
	}
	getLevel() {
		return this.geometryNode.level;
	}
	getBoundingSphere() {
		return this.geometryNode.boundingSphere;
	}
	getInfactBoundingSphere() {
		return this.geometryNode.infactBoundingSphere;
	}
	getBoundingBox() {
		return this.geometryNode.getBoundingBox();
	}
	getChildren() {
		let children = [];
		for (let i = 0; i < 8; i++) {
			if (this.children[i]) {
				children.push(this.children[i]);
			}
		}
		return children;
	}
	getName() {
		return this.geometryNode.name;
	}
}

class ModelTree extends THREE.Object3D {
	constructor() {
		super();
	}
	initialized() {
		return this.root !== null;
	}
}
class ModelOctreeGeometry {
	constructor() {
		this.url = null;
		this.octreeDir = null;
		this.boundingBox = null;
		this.root = null;
		this.nodes = null;
		this.objLoader = null;
		this.mtlLoader = null;
		this.glbLoader = null;
	}
}

/**
 *???????
 *
 */
class modelOctree extends ModelTree {
	constructor(geometry) {
		super();
		this.moGeometry = geometry;
		this.boundingBox = this.moGeometry.boundingBox;
		this.boundingSphere = this.boundingBox.getBoundingSphere(new THREE.Sphere());
		this.infactBoundingSphere = this.moGeometry.infactBoundingSphere;
		this.minimumNodePixelSize = 150;
		this.level = 0;
		//this.position.copy(geometry.offset);
		this.updateMatrix();

		this.showBoundingBox = false;
		this.boundingBoxNodes = [];
		this.loadQueue = [];
		this.visibleBounds = new THREE.Box3();
		this.visibleNodes = [];
		this.visibleGeometry = [];
		this.name = '';
		this._visible = true;

		{
			let box = [this.moGeometry.tightBoundingBox, this.getBoundingBoxWorld()]
				.find(v => v !== undefined);

			this.updateMatrixWorld(true);
			box = Utils.computeTransformedBoundingBox(box, this.matrixWorld);
			let bMin = box.min.z;
			let bMax = box.max.z;
		}
		this.root = this.moGeometry.root;

	}
	getBoundingBox() {
		let min = this.boundingBox.min.clone();
		let max = this.boundingBox.max.clone();
		max.add(this.moGeometry.offset);
		min.add(this.moGeometry.offset);
		let box = new THREE.Box3(min, max);
		return box;
	}
	getBoundingBoxWorld() {
		this.updateMatrixWorld(true);
		let box = this.boundingBox;
		let transform = this.matrixWorld;
		let tBox = Utils.computeTransformedBoundingBox(box, transform);
		return tBox;
	};
	setName(name) {
		this.name = name;
	}
	getName() {
		return this.name;
	}
	toTreeNode(geometryNode, parent) {
		//console.log("toTreeNode---",geometryNode,parent);
		let node = new ModelOctreeNode();
		let sceneNode = geometryNode.geometry;
		sceneNode.name = geometryNode.name;
		sceneNode.frustumCulled = false;

		node.geometryNode = geometryNode;
		node.sceneNode = sceneNode;
		node.model = this;
		node.children = [];
		node.boxHelper = geometryNode.boxHelper;

		for (let i = 0; i < 8; i++)
			node.children[i] = geometryNode.children[i];

		//??geometryNode??parent???,??????????
		if (!parent) {
			this.root = node;
			this.add(sceneNode);
		}
		else {
			let childIndex = parseInt(geometryNode.name[geometryNode.name.length - 1]);
			/*parent.sceneNode.add(sceneNode);*/
			this.add(sceneNode);
			parent.children[childIndex] = node;
			//console.log("has parent----------");
		}
		return node;
	}
}

function updateModels(models, camera, renderer) {
	updateVisibility(models, camera, renderer);
}

function disposeMemoray() {
	return new Promise(function (resolve, reject) {
		/*node.sceneNode.children[0].geometry.dispose();
		node.sceneNode.children[0].material.map.dispose();*/
		//console.log("disposing");
		resolve(0);
	});
}



let isLoadedNode = [];
//let unloadedGeometry = [];
let unloadedGeometryCopy = [];
let latestUnloadNode = [];
let weightDymic = 100;
function updateVisibility(models, camera, renderer) {
	//console.log("models:",models);
	let numVisibleNodes = 0;
	let numVisiblePoints = 0;

	let visibleNodes = [];
	let visibleGeometry = [];
	let unloadedGeometry = [];

	let lowestSpacing = Infinity;

	let s = updateVisibilityStructures(models, camera, renderer);//

	let frustums = s.frustums;
	let camObjPositions = s.camObjPositions;
	let priorityQueue = s.priorityQueue;

	let loadedToGPUThisFrame = 0;

	let domWidth = renderer.domElement.clientWidth;
	let domHeight = renderer.domElement.clientHeight;


	while (priorityQueue.size() > 0) {
		//console.log("priorityQueue-1:",priorityQueue.size());
		let element = priorityQueue.pop();
		let node = element.node;//node?modelOctreeGeometryNode????????????modelOctreeNode????
		let parent = element.parent;
		let nodeWeight = element.weight;
		let model = models[element.model];

		let box = node.getBoundingBox();
		let frustum = frustums[element.model];
		let camObjPos = camObjPositions[element.model];

		let insideFrustum = frustum.intersectsBox(box);
		//let maxLevel =  model.maxLevel || Infinity;
		//let level = node.getLevel();

		let visible = insideFrustum;
		let _bBrother = false;
		let tempName = node.name || node.geometryNode.name;
		let level = tempName.toString().length;

		/*if(!visible)//???????????
		{
			if(node.isTreeNode())
			{
				if(node.sceneNode.visible){
					node.sceneNode.visible=false;
					disposeMemoray(node,function () {
						//console.log("dispose ok3");
					});
				}
				//console.log("_bBrother:",_bBrother);
			}
			continue;
		}*/

		if (node.brotherNodeVisualable != undefined)
			_bBrother = node.brotherNodeVisualable;


		if (nodeWeight < weightDymic) {//?????????????????
			if (visible) {
				//console.log("name-weight<120:",tempName,nodeWeight,insideFrustum);
				let boolWeight = false;
				visible = visible && boolWeight;
			}
		}
		// ?????????????????????????? visible = true
		if (!visible && !_bBrother) {
			if (node.isTreeNode()) {
				//----------????????????????????????---------
				if (node.sceneNode.visible) {
					// ?????????????????????
					// ?????????????????????????
					if (parent && parent.sceneNode && !parent.sceneNode.visible) {
                        // Check if parent is actually empty, if so, we can't really "show" it effectively
                        // But we might need to show its siblings? 
                        // The original logic is: hide child, show parent.
                        
						// ???????
						parent.sceneNode.visible = true;
						if (parent.boxHelper) {
                            // Ensure parent boxHelper is placed correctly before showing
                            parent.boxHelper.matrix.identity();
							parent.boxHelper.visible = model.showBoundingBox;
                        }
						parent.childrenVisible = false;
						
						// ?????????????????????LOD??????
						// ??????????????????????????????
					}
					node.sceneNode.visible = false;//LOD??????????????
					if (node.boxHelper) node.boxHelper.visible = false;
                    // model.numVisibleNodes--; // Decrease count if we were tracking globally, but here we rebuild count every frame?
                    // Actually updateVisibilityStructures resets numVisibleNodes to 0.
                    // But we are in the loop.
                    // Wait, numVisibleNodes is 0 at start of updateVisibilityStructures.
                    // So we only increment.
                    // BUT, if node.sceneNode.visible becomes false, we should NOT increment.
                    // Ah, the loop continues.
				}
			}
			continue;
		}
		if (node.isGeometryNode()) {
			//if(!parent || parent.isTreeNode()){
			//console.log("tempname:",parent);
			if (node.isLoaded()/* && loadedToGPUThisFrame < 2*/) {
				//????????????????????????????
				node = model.toTreeNode(node, parent);
				loadedToGPUThisFrame++;
                // model.numVisibleNodes++; // Don't double count if it becomes a tree node
			}
			else {
				if (!node.isLoad) {
					isLoadedNode.push(tempName);
					//console.log("node:",node);
					unloadedGeometry.push(node);
					node.isLoad = true;
				}
			}
		}
		if (node.isTreeNode()) {
            if (node.sceneNode.visible) {
                model.numVisibleNodes++; // Only count visible tree nodes
            }
			//console.log("node:",node);
			if (model.showBoundingBox && !node.boxHelper) {
				let box = node.getBoundingBox();
				let boxHelper = new Box3Helper(box, 0xff0000);//0xff0000
				// Since we add boxHelper directly to sceneNode, and sceneNode is already transformed by model's matrixWorld,
				// applying matrixWorld to boxHelper will cause double-transformation.
				// We just need identity matrix here.
				boxHelper.matrixAutoUpdate = false;
				boxHelper.matrix.identity(); 
				node.boxHelper = boxHelper;
				node.sceneNode.add(boxHelper);
			}
			if (parent) {
				if (!node.childrenVisible) {
					node.sceneNode.visible = true;//??treeNode??????sceneNode.visible=true;????????
					if (node.boxHelper)
						node.boxHelper.visible = model.showBoundingBox;
					parent.childrenVisible = true;
				}

				if (parent.sceneNode && parent.sceneNode.visible) {
					let b = true;
					let tempb = false;
					
					// ??????????? JSON ?? childrenNum ??????
					// ?? JSON ?????childrenNum=8?????????1??
					// ?? visibleChildrenCount (1) < expected (8)?b=false?????????
					
					let expectedChildrenCount = 0;
					
					if (parent.geometryNode && parent.geometryNode.childrenNum !== undefined) {
						expectedChildrenCount = parent.geometryNode.childrenNum;
					} else {
						// ??????? geometryNode ? children ???
						for(let k=0; k<8; k++) {
							if(parent.geometryNode && parent.geometryNode.children && parent.geometryNode.children[k]) {
								expectedChildrenCount++;
							}
						}
					}
					
					let visibleChildrenCount = 0;
					for (let z = 0; z < parent.children.length; z++) {
						if (parent.children[z] === undefined)
							continue;
						if (parent.children[z].constructor === ModelOctreeNode && parent.children[z].sceneNode.visible) {
							visibleChildrenCount++;
						}
					}
					
					// ?????
					// 1. ?????????????????????
					if (visibleChildrenCount < expectedChildrenCount) {
						b = false;
					}

                    // Special case: If parent itself is empty (no geometry content), 
                    // we should hide it and show children if any child is visible.
                    if (parent.geometryNode && parent.geometryNode.isEmpty) {
                         // If any child is visible, we should consider parent "handled"
                         if (visibleChildrenCount > 0) {
                             b = true;
                         }
                    }

					if (b) {
						parent.sceneNode.visible = false;
						if (parent.boxHelper)
							parent.boxHelper.visible = false;
					}

				}
			}
			else//????????-????????????
			{
				if (!node.childrenVisible) {
                    // Check if node is empty before showing
                    let isEmpty = node.geometryNode && node.geometryNode.isEmpty;
					if (!node.sceneNode.visible && !isEmpty) {
						node.sceneNode.visible = true;
						if (node.boxHelper)
							node.boxHelper.visible = model.showBoundingBox;
					}
				}

			}
			// ensure boxHelper visibility stays in sync
			if (node.boxHelper) {
                // IMPORTANT: When node.sceneNode is rotated/translated via model.matrixWorld
                // The node.sceneNode.matrix is NOT what we want to copy directly if we are trying to apply the root model transform.
                // Box3Helper in this architecture was added to node.sceneNode!
                // This means the Box3Helper arleady inherits node.sceneNode.matrixWorld!
                // Setting boxHelper.matrix = model.matrixWorld actually applies the transform TWICE (once by parent, once by matrix).
                // To fix: Keep matrixAutoUpdate = false, and set matrix to Identity, OR just let it update naturally.
                // Let's reset its matrix to Identity because its parent (node.sceneNode) already has the correct matrixWorld.
                node.boxHelper.matrix.identity();
                
                if (node.sceneNode.visible) {
				    node.boxHelper.visible = model.showBoundingBox;
                } else {
                    node.boxHelper.visible = false;
                }
			}
			
			node.sceneNode.updateMatrix();
			// Fix the double transform bug here as well: we shouldn't multiply matrices if it's already a child!
            // The original code did: node.sceneNode.matrixWorld.multiplyMatrices(model.matrixWorld, node.sceneNode.matrix);
            // This is handled automatically by Three.js updateMatrixWorld if the hierarchy is set up correctly.
            // Since node.sceneNode was added to `this` (which is `model` / `modelOctree`), it is already a child of `model`.
            // Thus calling updateMatrixWorld on model will cascade down.
            // We just need to ensure the local matrix is updated.
            node.sceneNode.updateMatrixWorld();
		}

		let children = node.getChildren();
		let brotherNodeVisualable = false;
		let tempPriorityQueue = [];
		let _bChildrenVisuable = false;
		for (let i = 0; i < children.length; i++) {
			let child = children[i];
			//console.log("child:",child);
			let weight = 0;
			if (camera.isPerspectiveCamera) {//?????
				//console.log("isPerspectiveCamera");
				//??????????????
				let sphere = child.getInfactBoundingSphere();
				let center = sphere.center;
				//console.log("name-center:",child,center);
				//let distance = sphere.center.distanceTo(camObjPos);

				//???????????????????????
				let dx = camObjPos.x - center.x;
				let dy = camObjPos.y - center.y;
				let dz = camObjPos.z - center.z;

				let dd = dx * dx + dy * dy + dz * dz;
				let distance = Math.sqrt(dd);
				//child.distance=distance;
				//console.log("name-distance:",child.name,distance);

				let radius = sphere.radius;

				//??????????????????
				let fov = (camera.fov * Math.PI) / 180;
				//????????????????????
				let slope = Math.tan(fov / 2);
				//????????????????????????????????
				let projFactor = (0.5 * domHeight) / (slope * distance);
				//console.log("name-projFactor:",child.name,projFactor);
				//?????????????????????????????
				let screenPixelRadius = radius * projFactor;
				//console.log("name-screenPixelRadius:",child.name,screenPixelRadius);
				//???????????????????????????????????
				//????????????minimumNodePixelSize??????????????
				/*if (screenPixelRadius < model.minimumNodePixelSize) {
					continue;
				}*/

				//???weight=?????????????????????????????
				//?????????????? ???????
				weight = screenPixelRadius;
				//console.log("name-weight:",child.name,weight);
				if (distance - radius < 0) {//?????????????????
					//console.log("------------------");
					weight = (Number.MAX_VALUE);
				}
				if (weight >= weightDymic) {
					brotherNodeVisualable = true;
					_bChildrenVisuable = true;
				}
				tempPriorityQueue.push({ model: element.model, node: child, parent: node, weight: weight })
			}
			else//?????
			{
				/*let bb = child.getBoundingBox();
				let distance = child.getBoundingSphere().center.distanceTo(camObjPos);
				let diagonal = bb.max.clone().sub(bb.min).length();
				weight = diagonal / distance;*/
			}
		}
		while (tempPriorityQueue.length > 0)//??????????????????????????????????????
		{
			let tp = tempPriorityQueue.pop();
			tp.node.brotherNodeVisualable = brotherNodeVisualable;
			tp.node.weight = tp.weight;
			priorityQueue.push({ model: tp.model, node: tp.node, parent: tp.parent, weight: tp.weight });
		}

	}// end priority queue loop
	//??????????????????
	for (let i = 0; i < unloadedGeometry.length; i++) {
		let unlodaNode = unloadedGeometry[i];
		unlodaNode.loadHierachyThenModel(false);
	}

}


function des(node1, node2) {
	return node2.name - node1.name;
}
function removeByValue(arr, val) {
	for (let i = 0; i < arr.length; i++) {
		if (arr[i] === val) {
			arr.splice(i, 1);
			break;
		}
	}
}
function removeUnloadGeoByName(arr, val) {
	for (let i = 0; i < arr.length; i++) {
		if (arr[i].name === val) {
			arr.splice(i, 1);
			break;
		}
	}
}
/**
 * ?????obj????????
 * @param mesh  mesh????
 * */
let clearCache = item => {
	item.geometry.dispose();
	item.material.dispose();
	console.log("dispose ok");
};
let removeObj = obj => {
	//console.log("obj:",obj);
	let arr = obj.children;//.filter(x => x);
	arr.forEach(item => {
		if (item.children.length) {
			removeObj(item);
		} else {
			clearCache(item);
			//console.log("item:",item);
			//item.clear();
		}
	});
	//console.log("obj:",obj);
	//obj.clear();
	arr = null;
};
function updateVisibilityStructures(models, camera, renderer) {
	let frustums = [];
	let camObjPositions = [];
	let priorityQueue = new BinaryHeap(function (x) {//?????????????????????????weight???????weight???????????
		return 1 / x.weight;
	});

	for (let i = 0; i < models.length; i++) {
		let model = models[i];
		//console.log("model"+i+":",model);
		/*if (!model.initialized()) {
			continue;
		}
*/
		model.numVisibleNodes = 0;
		model.numVisiblePoints = 0;
		model.deepestVisibleLevel = 0;
		model.visibleNodes = [];
		model.visibleGeometry = [];

		//--------------------------------//
		// frustum in object space
		camera.updateMatrixWorld();
		let frustum = new THREE.Frustum();
		let viewI = camera.matrixWorldInverse;// ???????=????????????????
		let world = model.matrixWorld;//??????????????????
		//console.log("world:",world);

		//console.log("model:",model);
		// use close near plane for frustum intersection
		let frustumCam = camera.clone();
		// Avoid making near too small, otherwise projection matrix breaks or frustum culls everything
		frustumCam.near = Math.max(camera.near, 0.1);
		frustumCam.updateProjectionMatrix();
		let proj = frustumCam.projectionMatrix;//??????????????

		let fm = new THREE.Matrix4().multiply(proj).multiply(viewI).multiply(world);//???????????????
		frustum.setFromMatrix(fm);
		frustums.push(frustum);


		// camera position in object space
		let view = camera.matrixWorld;//????????????????
		let worldI = new THREE.Matrix4().getInverse(world);//???????
		let camMatrixObject = new THREE.Matrix4().multiply(worldI).multiply(view);
		let camObjPos = new THREE.Vector3().setFromMatrixPosition(camMatrixObject);//???????????????????????????
		camObjPositions.push(camObjPos);
		///-----------------------------------------------
		model.root.brotherNodeVisualable = true;

		if (model.visible && model.root !== null) {
			priorityQueue.push({ model: i, node: model.root, weight: Number.MAX_VALUE });
		}
	}

	return {
		'frustums': frustums,
		'camObjPositions': camObjPositions,
		'priorityQueue': priorityQueue
	};
}

function createNodebyJsonInfo(modelJson, callback) {
	//console.log("ModelJsonName:",modelJson);
	let modelOctGeo = new ModelOctreeGeometry();
	modelOctGeo.name = parseInt(modelJson.name);
	modelOctGeo.triangleNum = modelJson.triangleNum;
	modelOctGeo.vertexNum = modelJson.vertexNum;
	modelOctGeo.threshold = modelJson.threshold;

	let min = new THREE.Vector3(modelJson.boundingBox.lx, modelJson.boundingBox.ly, modelJson.boundingBox.lz);
	let max = new THREE.Vector3(modelJson.boundingBox.ux, modelJson.boundingBox.uy, modelJson.boundingBox.uz);
	let boundingBox = new THREE.Box3(min, max);
	modelOctGeo.boundingSphere = boundingBox.getBoundingSphere(new THREE.Sphere());
	let tightBoundingBox = boundingBox.clone();
	let offset = min.clone();

	boundingBox.min.sub(offset);//????????
	boundingBox.max.sub(offset);

	/*tightBoundingBox.min.sub(offset);
	tightBoundingBox.max.sub(offset);*/


	modelOctGeo.boundingBox = boundingBox;
	modelOctGeo.tightBoundingBox = tightBoundingBox;
	modelOctGeo.offset = offset;
	/*	modelOctGeo.objLoader=new OBJLoader2();
		modelOctGeo.mtlLoader=new MTLLoader();*/
	modelOctGeo.glbLoader = new GLTFLoader();
	modelOctGeo.childrenNum = modelJson.childrenNum;

	/*let inafactBoxMin = new THREE.Vector3(modelJson.infactAabbBox.lx, modelJson.infactAabbBox.ly, modelJson.infactAabbBox.lz);
	let inafactBoxMax = new THREE.Vector3(modelJson.infactAabbBox.ux, modelJson.infactAabbBox.uy, modelJson.infactAabbBox.uz);
	let infactAabbBox=new THREE.Box3(inafactBoxMin, inafactBoxMax);
	let infactOffset=inafactBoxMin.clone();
	modelOctGeo.infactAabbBox=infactAabbBox;
	modelOctGeo.infactOffset=infactOffset;*/

	typeof (callback) === 'function' && callback(modelOctGeo);
}


/***
 * ????????
 */
class WorkerPool {
	constructor() {
		this.workers = {};
	}

	getWorker(url) {
		if (!this.workers[url]) {
			this.workers[url] = [];
		}

		if (this.workers[url].length === 0) {
			console.log("workerUrl:", url);
			let worker = new Worker(url);
			this.workers[url].push(worker);
		}
		let worker = this.workers[url].pop();

		return worker;
	}

	returnWorker(url, worker) {
		this.workers[url].push(worker);
	}
}
const workerPool = new WorkerPool();
class modelBatcher {
	constructor(node) {
		this.node = node;
	}

	push(gltfPath) {
		let workerPath = '/gltfLoadWorker.js';
		let worker = workerPool.getWorker(workerPath);
		let node = this.node;

		worker.onmessage = (e) => {
			console.log("received");
			node.geometry = e.data.glb.scene;
			node.loaded = true;
			node.loading = false;
			node.scene.scene.add(e.data.glb.scene);
			workerPool.returnWorker(workerPath, worker);
		};

		let message = {
			glbPath: gltfPath
			//GLTFLoader:node
		};
		worker.postMessage(message, [node]);
	};
}

export { Viewer, LODScene, modelLod };
