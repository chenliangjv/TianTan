import assert from 'node:assert/strict'
import test from 'node:test'
import { modelLod } from '../src/assets/modelLOD/build/fullStackLodControl.js'
import { renderableRootCode } from '../src/utils/modelRootCode.js'

test('LOD node IDs keep the numeric octree ID when root codes contain underscores', () => {
  const lod = new modelLod()
  lod.setRootNodeIds(['89_天坛_d2_root_5'])
  lod.setBaseUrl('/api/data/files/')

  assert.equal(lod.getParentId('89_天坛_d2_root_5'), null)
  assert.equal(lod.getParentId('89_1'), '89_天坛_d2_root_5')
  assert.equal(lod.getParentId('89_17'), '89_1')
  assert.equal(lod.getParentId('89_177'), '89_17')
  assert.equal(lod.getNodeDepth('89_天坛_d2_root_5'), 0)

  let requestedUrl
  lod.glbLoader = { load(url) { requestedUrl = url } }
  lod._startNodeLoad('89_天坛_d2_root_5', {}, lod.loadGeneration)
  assert.equal(requestedUrl, '/api/data/files/89/天坛_d2_root_5/天坛_d2_root_5.glb')
  lod._startNodeLoad('89_17', {}, lod.loadGeneration)
  assert.equal(requestedUrl, '/api/data/files/89/17/17.glb')
})

test('numeric root codes still use their code prefixes as parents', () => {
  const lod = new modelLod()
  lod.setRootNodeIds(['60_1'])
  assert.equal(lod.getParentId('60_1'), null)
  assert.equal(lod.getParentId('60_17'), '60_1')
  assert.equal(lod.getParentId('60_177'), '60_17')
})

test('named source folders use their renderable child as the viewer root', () => {
  assert.equal(renderableRootCode('天坛_d2_root_5'), '1')
  assert.equal(renderableRootCode('1'), '1')
})
