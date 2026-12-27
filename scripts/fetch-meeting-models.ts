// The models of meeting notes (docs/36-meeting-notes-research.md), bundled
// with the app: GigaAM v4 CTC with punctuation (ai-babai's ONNX export),
// campplus for telling voices apart, pyannote's segmentation for saying when
// each of them speaks, and DPDFNet-2 for taking the noise out of a recorded
// call's microphone, and Silero VAD for dictation's phrases. Pinned to a commit and checked by hash;
// a file already here with the right hash is not fetched again. Dictation's own
// models (docs/93-tinyasr-dictation.md) — tinyasr en-ru-uk, its Silero VAD and
// tinylid — go to the sibling `models/tinyasr/`, fetched by the same run.
//
//   bun scripts/fetch-meeting-models.ts [out dir]   (default: src-tauri/models/meeting)
//
// The names here are the ones `infra::speech::speech::MODEL_FILES`, `DICTATION_FILES`
// and `DIARIZATION_MODEL` read; the tinyasr ones, `infra::speech::tinyasr::MODEL_FILES`.

import { mkdirSync, renameSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2] ?? "src-tauri/models/meeting");
mkdirSync(out, { recursive: true });

const gigaam =
  "https://huggingface.co/ai-babai/gigaam-v4-onnx/resolve/d39e2a200f596315acef7003d246b65a73e9a327/ctc-e2e";
const voices = "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/0743f301363dec56491a490f6d6cbc9d67f9a3bf";
// The voice model's licence, Apache 2.0 — its ModelScope card
// (iic/speech_campplus_sv_zh_en_16k-common_advanced) and the 3D-Speaker repo;
// the Hugging Face copy above carries none. Apache asks for it beside the weights.
const threeDSpeaker = "https://raw.githubusercontent.com/modelscope/3D-Speaker/065629c313eaf1a01c65c640c46d77e61e9607b4";
// sherpa-onnx's export of DPDFNet-2 (16 kHz). A release asset, not a commit:
// the hash is what holds it. Apache 2.0, as Ceva's repository says.
const denoiser = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models";
const dpdfnet = "https://raw.githubusercontent.com/ceva-ip/DPDFNet/9bd9844a227bb6aa57e55588d8d0e961fcff1c46";

// Silero VAD's license (MIT); the model itself comes with tinyasr.
const silero = "https://raw.githubusercontent.com/snakers4/silero-vad/066409f3d9db45a30d21dfcbf9147826ffdd7052";
// pyannote's segmentation ships as a .tar.bz2 with export scripts and a second,
// int8 weight beside it; only `model.onnx` and its licence are kept, under the
// flat name `infra::speech::speech::DIARIZATION_MODEL` reads. The hash of what comes out
// is what holds it, as with the release assets above. MIT, as the archive's
// LICENSE says.
const segmentation = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2";
const pyannoteModel = "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079";
const pyannoteLicense = "14d7016ad68e7394d6e6b78d96cc2ae431c905287b89674cfdf021e79e62b8ba";

const files: [name: string, url: string, sha256: string][] = [
  // The graph keeps its repo name `model.int8.onnx`; here it is `gigaam.int8.onnx`,
  // flat and self-describing beside the other models, as pyannote's is.
  ["gigaam.int8.onnx", `${gigaam}/model.int8.onnx`, "0f61ec8ca69517cb68e24531c5000053b80ab84cf7071cc294571edfae493462"],
  ["tokens.txt", `${gigaam}/tokens.txt`, "c6a37fab667d53c37e66835c90083808daa116c3993c5e93ce518b5a3896de6e"],
  ["GigaAM-LICENSE", `${gigaam}/LICENSE`, "d02ed0afc408cb4ed5eb34b233096ad8c3db8b6751cd9385276a6725dbf92925"],
  [
    "campplus.onnx",
    `${voices}/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`,
    "aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2",
  ],
  ["campplus-LICENSE", `${threeDSpeaker}/LICENSE`, "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"],
  ["dpdfnet2.onnx", `${denoiser}/dpdfnet2.onnx`, "ce35d6025fc71df0ef10d1540e1b7916837bbfe5f6896deb744508d2cad487a9"],
  ["DPDFNet-LICENSE", `${dpdfnet}/LICENSE`, "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"],
];

const hashOf = (bytes: Uint8Array): string => {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex");
};

async function sha256(path: string): Promise<string> {
  return hashOf(new Uint8Array(await Bun.file(path).arrayBuffer()));
}

for (const [name, url, hash] of files) {
  const path = join(out, name);
  if (existsSync(path) && (await sha256(path)) === hash) continue;
  console.log(`fetching ${name}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const partial = `${path}.partial`;
  // Read whole, not streamed: Bun 1.3.9 hangs writing a response's stream once a
  // large file was read the way `sha256` reads it — the body never comes.
  await Bun.write(partial, await response.arrayBuffer());
  const got = await sha256(partial);
  if (got !== hash) throw new Error(`${name}: sha256 ${got}, expected ${hash}`);
  renameSync(partial, path);
}
// v3's three-file transducer, replaced by v4's single graph: a machine that
// fetched v3 would otherwise bundle its dead weights beside the new model.
for (const stale of ["encoder.int8.onnx", "decoder.onnx", "joiner.onnx"]) rmSync(join(out, stale), { force: true });
// Dictation moved to tinyasr's own Silero v5: the sherpa copy and its license
// here are dead weights a machine that fetched them would otherwise bundle.
for (const stale of ["silero_vad.onnx", "Silero-LICENSE"]) rmSync(join(out, stale), { force: true });
const diarization = join(out, "pyannote_segmentation.onnx");
const pyannoteLicence = join(out, "pyannote-LICENSE");
if (!existsSync(diarization) || (await sha256(diarization)) !== pyannoteModel || !existsSync(pyannoteLicence)) {
  console.log("fetching pyannote_segmentation.onnx");
  const archive = join(out, "pyannote.tar.bz2");
  const response = await fetch(segmentation);
  if (!response.ok) throw new Error(`${segmentation}: ${response.status}`);
  await Bun.write(archive, await response.arrayBuffer());
  const unpacked = Bun.spawnSync(["tar", "xjf", archive, "-C", out]);
  if (unpacked.exitCode !== 0) throw new Error(`tar: ${unpacked.stderr.toString()}`);
  const dir = join(out, "sherpa-onnx-pyannote-segmentation-3-0");
  rmSync(diarization, { force: true });
  rmSync(pyannoteLicence, { force: true });
  renameSync(join(dir, "model.onnx"), diarization);
  renameSync(join(dir, "LICENSE"), pyannoteLicence);
  rmSync(dir, { recursive: true, force: true });
  rmSync(archive, { force: true });
  const modelHash = await sha256(diarization);
  if (modelHash !== pyannoteModel) throw new Error(`pyannote_segmentation.onnx: sha256 ${modelHash}, expected ${pyannoteModel}`);
  const licenceHash = await sha256(pyannoteLicence);
  if (licenceHash !== pyannoteLicense) throw new Error(`pyannote-LICENSE: sha256 ${licenceHash}, expected ${pyannoteLicense}`);
}
// Dictation's models (docs/93-tinyasr-dictation.md): tinyasr en-ru-uk, its own
// Silero VAD (v5 — tinyasr reads v5/v6, not the sherpa copy above) and tinylid
// for the spoken language. Pinned to a commit of dkaraush/tinyasr; the packed
// hash holds what is fetched, the unpacked hash what is kept — tinyasr's
// load_file reads the uncompressed file. GPL-3.0-or-later, as the repo's LICENSE
// says; the models were trained primarily on YODAS v3 (CC BY 3.0) — the notice
// beside the weights carries the attribution.
const tinyasr = "https://raw.githubusercontent.com/dkaraush/tinyasr/39021c5372df3d311c9968583c60331e03ab097b";
const dictation = resolve(out, "../tinyasr");
mkdirSync(dictation, { recursive: true });
const packed: [name: string, path: string, gz: string, plain: string][] = [
  ["en-ru-uk.tzf", "models/en-ru-uk.tzf.gz", "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53", "78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69"],
  ["silero_vad.onnx", "models/silero_vad.onnx.gz", "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"],
  ["tinylid.bin", "models/tinylid.bin.gz", "3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79", "fd4535843d26625a3267b5ca269e145007c62188da718672930bb409653e64bc"],
];
for (const [name, path, gz, plain] of packed) {
  const target = join(dictation, name);
  if (existsSync(target) && (await sha256(target)) === plain) continue;
  console.log(`fetching ${name}`);
  const response = await fetch(`${tinyasr}/${path}`);
  if (!response.ok) throw new Error(`${tinyasr}/${path}: ${response.status}`);
  const packedBytes = new Uint8Array(await response.arrayBuffer());
  const gotGz = hashOf(packedBytes);
  if (gotGz !== gz) throw new Error(`${name}: sha256 ${gotGz}, expected ${gz}`);
  const bytes = Bun.gunzipSync(packedBytes);
  const gotPlain = hashOf(bytes);
  if (gotPlain !== plain) throw new Error(`${name}: unpacked sha256 ${gotPlain}, expected ${plain}`);
  const partial = `${target}.partial`;
  await Bun.write(partial, bytes);
  renameSync(partial, target);
}
const tinyasrLicense = join(dictation, "TinyASR-LICENSE");
const tinyasrLicenseHash = "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986";
if (!existsSync(tinyasrLicense) || (await sha256(tinyasrLicense)) !== tinyasrLicenseHash) {
  console.log("fetching TinyASR-LICENSE");
  const response = await fetch(`${tinyasr}/LICENSE`);
  if (!response.ok) throw new Error(`${tinyasr}/LICENSE: ${response.status}`);
  const partial = `${tinyasrLicense}.partial`;
  await Bun.write(partial, await response.arrayBuffer());
  const got = await sha256(partial);
  if (got !== tinyasrLicenseHash) throw new Error(`TinyASR-LICENSE: sha256 ${got}, expected ${tinyasrLicenseHash}`);
  renameSync(partial, tinyasrLicense);
}
// The VAD here is Silero's: MIT asks for its text beside every copy.
const sileroLicense = join(dictation, "Silero-LICENSE");
const sileroLicenseHash = "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b";
if (!existsSync(sileroLicense) || (await sha256(sileroLicense)) !== sileroLicenseHash) {
  console.log("fetching Silero-LICENSE");
  const response = await fetch(`${silero}/LICENSE`);
  if (!response.ok) throw new Error(`${silero}/LICENSE: ${response.status}`);
  const partial = `${sileroLicense}.partial`;
  await Bun.write(partial, await response.arrayBuffer());
  const got = await sha256(partial);
  if (got !== sileroLicenseHash) throw new Error(`Silero-LICENSE: sha256 ${got}, expected ${sileroLicenseHash}`);
  renameSync(partial, sileroLicense);
}
await Bun.write(
  join(dictation, "TinyASR-NOTICE"),
  `TinyASR models (en-ru-uk, tinylid) were trained primarily on YODAS v3 (ESPnet),
licensed CC BY 3.0: https://creativecommons.org/licenses/by/3.0/
Dataset: https://huggingface.co/datasets/espnet/yodas3
Voice activity detection uses Silero VAD (MIT): https://github.com/snakers4/silero-vad
`,
);
console.log(`meeting models in ${out}`);
console.log(`dictation models in ${dictation}`);
