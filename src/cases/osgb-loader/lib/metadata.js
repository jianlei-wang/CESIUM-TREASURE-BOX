// metadata.js -- read a ContextCapture / Smart3D metadata.xml and build the
// local ENU frame the .osgb database lives in.
//
// The sample database declares:
//
//   <SRS>ENU:48.21221,124.61605</SRS>
//   <SRSOrigin>0,0,0</SRSOrigin>
//
// i.e. tile coordinates are metres in an East-North-Up frame whose origin is a
// (latitude, longitude) on the WGS84 ellipsoid. Cesium's
// Transforms.eastNorthUpToFixedFrame produces exactly that frame.

import { Cartesian3, Ellipsoid, Matrix4, Transforms } from 'cesium'

export async function loadModelMetadata(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`)

  const text = await response.text()
  const doc = new DOMParser().parseFromString(text, 'text/xml')
  if (doc.querySelector('parsererror')) throw new Error(`invalid metadata XML: ${url}`)

  const srs = (doc.querySelector('SRS') && doc.querySelector('SRS').textContent || '').trim()
  const originText = (doc.querySelector('SRSOrigin') && doc.querySelector('SRSOrigin').textContent || '0,0,0').trim()

  return Object.assign({ srs, origin: parseVec3(originText) }, parseSrs(srs))
}

function parseSrs(srs) {
  const enu = /^ENU:\s*([-+\d.eE]+)\s*,\s*([-+\d.eE]+)\s*$/.exec(srs)
  if (enu) {
    return {
      kind: 'ENU',
      latitude: parseFloat(enu[1]),
      longitude: parseFloat(enu[2])
    }
  }

  const epsg = /^EPSG:\s*(\d+)\s*$/i.exec(srs)
  if (epsg) return { kind: 'EPSG', code: parseInt(epsg[1], 10) }

  return { kind: 'UNKNOWN' }
}

function parseVec3(text) {
  const parts = text.split(',').map((s) => parseFloat(s))
  return {
    x: Number.isFinite(parts[0]) ? parts[0] : 0,
    y: Number.isFinite(parts[1]) ? parts[1] : 0,
    z: Number.isFinite(parts[2]) ? parts[2] : 0
  }
}

export function createEnuFrame(meta, originHeight = 0) {
  if (meta.kind !== 'ENU') throw new Error(`unsupported SRS "${meta.srs}": expected ENU:latitude,longitude`)

  const base = Cartesian3.fromDegrees(meta.longitude, meta.latitude, originHeight)
  const enuToEcef = Transforms.eastNorthUpToFixedFrame(base, Ellipsoid.WGS84, new Matrix4())

  if (meta.origin.x || meta.origin.y || meta.origin.z) {
    Matrix4.multiplyByTranslation(enuToEcef, new Cartesian3(meta.origin.x, meta.origin.y, meta.origin.z), enuToEcef)
  }

  const originECEF = Matrix4.multiplyByPoint(enuToEcef, Cartesian3.ZERO, new Cartesian3())
  const ecefToEnu = Matrix4.inverse(enuToEcef, new Matrix4())

  return { originECEF, enuToEcef, ecefToEnu, meta }
}
