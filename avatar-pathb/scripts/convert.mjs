#!/usr/bin/env node
/**
 * FBX (Mixamo) → GLB, with every animation merged onto each character.
 *
 *   assets/characters/teacher_m.fbx, teacher_f.fbx   (T-pose, "with skin")
 *   assets/anims/*.fbx                                ("without skin", same rig)
 *        ↓  npm run convert
 *   public/avatars/teacher_m.glb, teacher_f.glb      (clips named after the files)
 *   public/avatars/anims.glb                         (all clips on a bare Mixamo skeleton;
 *                                                     the app retargets them onto the
 *                                                     placeholder until characters exist)
 *
 * 1. Each FBX is converted with FBX2glTF (npm `fbx2gltf`, which ships the
 *    binary). If that fails, a fallback uses three.js FBXLoader + GLTFExporter
 *    in Node (no textures).
 * 2. Clips are copied onto each character by bone name with glTF-Transform.
 *    Root motion (Hips x/z) is removed except for walk_short (download it
 *    "in place" anyway: the app moves the teacher itself).
 * A failed file is logged and skipped; the run never stops for one file.
 *
 * Options: --assets <dir> (default assets)  --out <dir> (default public/avatars)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { execFileSync } from 'node:child_process';
import { dropCharacterClips, fixMixamoMaterials, hipsDrift, isMixamoSkeleton, mergeClip } from './lib/merge.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? path.resolve(process.argv[i + 1]) : path.join(root, dflt);
};
const ASSETS = arg('assets', 'assets');
const OUT = arg('out', 'public/avatars');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pathb-convert-'));
const io = new NodeIO();
const MAX_TEX = Number(process.env.PATHB_MAX_TEX ?? 1024);
const FFMPEG = ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((f) => fs.existsSync(f)) ?? 'ffmpeg';

/**
 * Phones: textures down to MAX_TEX px. Colour maps without alpha and normal
 * maps → JPEG; colour maps used by alpha-tested materials stay PNG (alpha).
 * Uses ffmpeg (free) to decode/resize; if it is missing, textures are kept.
 */
function shrinkTextures(doc) {
  const notes = [];
  for (const t of doc.getRoot().listTextures()) {
    const img = t.getImage();
    const [w, h] = t.getSize() ?? [0, 0];
    if (!img) continue;
    const mats = t.listParents().filter((p) => p.propertyType === 'Material');
    const isNormal = mats.some((m) => m.getNormalTexture() === t);
    const needsAlpha = mats.some((m) => m.getBaseColorTexture() === t && m.getAlphaMode() !== 'OPAQUE');
    const ext = needsAlpha ? 'png' : 'jpg';
    const src = path.join(TMP, `tex_in_${Math.random().toString(36).slice(2)}${t.getMimeType() === 'image/png' ? '.png' : '.jpg'}`);
    const dst = src.replace(/tex_in_/, 'tex_out_').replace(/\.(png|jpg)$/, `.${ext}`);
    fs.writeFileSync(src, img);
    const scale = `scale='min(${MAX_TEX},iw)':'min(${MAX_TEX},ih)':force_original_aspect_ratio=decrease`;
    try {
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', src, '-vf', scale, ...(needsAlpha ? ['-pix_fmt', 'rgba', '-compression_level', '9'] : ['-q:v', isNormal ? '2' : '3']), dst]);
      const out = fs.readFileSync(dst);
      t.setImage(new Uint8Array(out)).setMimeType(needsAlpha ? 'image/png' : 'image/jpeg');
      t.setURI(t.getURI().replace(/\.(png|jpe?g)$/i, `.${ext}`));
      notes.push(`${t.getName()} ${w}px ${(img.byteLength / 1e6).toFixed(1)} MB → ≤${MAX_TEX}px ${ext} ${(out.byteLength / 1e6).toFixed(2)} MB`);
    } catch (e) {
      notes.push(`${t.getName()}: kept (ffmpeg failed: ${String(e.message).split('\n')[0]})`);
    }
  }
  return notes;
}
const report = [];

const log = (status, file, detail = '') => {
  report.push({ status, file: path.relative(root, file) || file, detail });
  console.log(`${status === 'ok' ? '✔' : status === 'warn' ? '!' : '✖'} ${path.relative(root, file)} ${detail}`);
};

async function fbx2glb(src) {
  const dest = path.join(TMP, path.basename(src).replace(/\.fbx$/i, '') + '.glb');
  try {
    const convert = require('fbx2gltf');
    await convert(src, dest, ['--anim-framerate', 'bake30']);
    return { file: dest, via: 'FBX2glTF' };
  } catch (e) {
    const first = String(e.message ?? e).split('\n').slice(0, 3).join(' ');
    console.warn(`  FBX2glTF failed for ${path.basename(src)} (${first}); trying three.js FBXLoader fallback`);
    await threeFallback(src, dest);
    return { file: dest, via: 'three FBXLoader fallback (no textures)' };
  }
}

/** Fallback: three.js FBXLoader + GLTFExporter in Node, with tiny DOM stubs. */
async function threeFallback(src, dest) {
  globalThis.self ??= globalThis;
  globalThis.window ??= globalThis;
  globalThis.document ??= {
    createElementNS: () => ({ style: {}, addEventListener() {}, removeEventListener() {}, setAttribute() {} }),
    createElement: () => ({ style: {}, getContext: () => null }),
  };
  globalThis.FileReader ??= class {
    readAsArrayBuffer(blob) { blob.arrayBuffer().then((b) => { this.result = b; this.onloadend?.(); this.onload?.(); }); }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((b) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(b).toString('base64')}`;
        this.onloadend?.(); this.onload?.();
      });
    }
  };
  const THREE = await import('three');
  const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const buf = fs.readFileSync(src);
  const group = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  group.traverse((o) => {
    if (o.material) for (const m of [].concat(o.material)) for (const k of Object.keys(m)) if (m[k]?.isTexture) m[k] = null;
  });
  const glb = await new GLTFExporter().parseAsync(group, { binary: true, animations: group.animations ?? [] });
  fs.writeFileSync(dest, Buffer.from(glb));
  void THREE;
}

async function main() {
  const charDir = path.join(ASSETS, 'characters');
  const animDir = path.join(ASSETS, 'anims');
  const list = (d, re = /\.fbx$/i) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => re.test(f)).sort().map((f) => path.join(d, f)) : []);
  // Characters: FBX or GLB/glTF (any humanoid; see config/bonemap.json).
  const characters = list(charDir, /^teacher_[mf]\.(fbx|glb|gltf)$/i);
  const anims = list(animDir);
  fs.mkdirSync(OUT, { recursive: true });
  if (!characters.length) {
    console.log(`! No characters in ${path.relative(root, charDir)}/ (expected teacher_m.fbx and/or teacher_f.fbx): converting the animations only.`);
  }

  // Convert every animation once (shared by both characters).
  const animDocs = [];
  for (const a of anims) {
    const name = path.basename(a).replace(/\.fbx$/i, '').toLowerCase();
    try {
      const { file, via } = await fbx2glb(a);
      const doc = await io.read(file);
      // Root motion: the app moves the teacher itself, so every clip must be in place.
      const drift = hipsDrift(doc);
      const strip = name !== 'walk_short' || drift > 0.05;
      animDocs.push({ name, doc, src: a, strip });
      const rm = name === 'walk_short'
        ? (drift > 0.05 ? `; NOT in place (hips travel ${(drift * 100).toFixed(0)} cm) → root motion stripped` : `; in place (hips drift ${(drift * 100).toFixed(1)} cm)`)
        : '';
      log('ok', a, `→ clip "${name}" (${via})${rm}`);
    } catch (e) {
      log('fail', a, `skipped: ${e.message ?? e}`);
    }
  }

  // Animation library: every clip on one bare skeleton (the first animation's).
  if (animDocs.length) {
    const lib = await io.readBinary(await io.writeBinary(animDocs[0].doc));
    dropCharacterClips(lib);
    const names = [];
    for (const { name, doc: adoc, src, strip } of animDocs) {
      try {
        mergeClip(lib, adoc, name, { inPlace: strip });
        names.push(name);
      } catch (e) {
        log('fail', src, `not added to anims.glb: ${e.message ?? e}`);
      }
    }
    const out = path.join(OUT, 'anims.glb');
    await io.write(out, lib);
    log('ok', out, `animation library: ${names.join(', ')}`);
  }

  for (const c of characters) {
    const id = path.basename(c).replace(/\.(fbx|glb|gltf)$/i, '').toLowerCase();
    let doc;
    try {
      const { file, via } = /\.fbx$/i.test(c) ? await fbx2glb(c) : { file: c, via: 'GLB input' };
      doc = await io.read(file);
      const dropped = dropCharacterClips(doc);
      log('ok', c, `character converted (${via})${dropped.length ? `, dropped its own takes: ${dropped.join(', ')}` : ''}`);
      for (const ch of fixMixamoMaterials(doc)) console.log(`    material ${ch}`);
      for (const n of shrinkTextures(doc)) console.log(`    texture ${n}`);
    } catch (e) {
      log('fail', c, `skipped: ${e.message ?? e}`);
      continue;
    }
    const clips = [];
    const mixamo = isMixamoSkeleton(doc);
    if (!mixamo) console.log(`    ${id}: not a Mixamo skeleton → clips are NOT merged; set "retarget": true for it in config/characters.json (the app retargets anims.glb at load)`);
    for (const { name, doc: adoc, src, strip } of mixamo ? animDocs : []) {
      try {
        const r = mergeClip(doc, adoc, name, { inPlace: strip });
        clips.push(name);
        if (r.skipped.length) log('warn', src, `on ${id}: ${r.skipped.length} channel(s) had no matching bone (${r.skipped.slice(0, 4).join(', ')}…)`);
      } catch (e) {
        log('fail', src, `not merged onto ${id}: ${e.message ?? e}`);
      }
    }
    const out = path.join(OUT, `${id}.glb`);
    try {
      await io.write(out, doc);
      log('ok', out, `${(fs.statSync(out).size / 1e6).toFixed(1)} MB, clips: ${clips.join(', ') || '(none)'}`);
    } catch (e) {
      log('fail', out, `write failed: ${e.message ?? e}`);
    }
  }
  const failed = report.filter((r) => r.status === 'fail').length;
  console.log(`\nDone: ${report.filter((r) => r.status === 'ok').length} ok, ${failed} failed/skipped. Next: npm run snapshot (tier-C PNGs).`);
}

main()
  .catch((e) => console.error('convert crashed:', e))
  .finally(() => fs.rmSync(TMP, { recursive: true, force: true }));
