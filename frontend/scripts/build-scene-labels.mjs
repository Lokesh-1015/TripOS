// Works out SigLIP's text embedding for each scene once, so browsers only download the image half of the model.
// Run: node scripts/build-scene-labels.mjs [test images...]   It writes src/lib/smartAlbums/sceneLabels.json.
import { writeFileSync } from "node:fs";
import { AutoProcessor, AutoTokenizer, RawImage, SiglipTextModel, SiglipVisionModel } from "@huggingface/transformers";

const MODEL = "Xenova/siglip-base-patch16-224";
const REVISION = "4649052661e53c7000355844105f8a1792088239";
// Several ways of saying each scene, averaged, so one wording doesn't decide everything.
const PROMPTS = {
  nature: ["a photo of a forest", "a photo of a lake surrounded by trees", "a photo of a green landscape", "a photo of a waterfall", "a photo of a garden with flowers"],
  mountains: ["a photo of mountains", "a photo of snowy mountain peaks", "a photo of a valley in the hills", "a photo of a mountain road"],
  beach: ["a photo of a beach", "a photo of the sea and waves", "a photo of a river", "a photo of boats on the water"],
  food: ["a photo of food", "a photo of a meal on a plate", "a photo of drinks", "a photo of street food", "a photo of a restaurant table with dishes", "a photo of dessert"],
  city: ["a photo of a city street", "a photo of buildings and traffic", "a photo of a busy market", "a photo of a skyline"],
  monuments: ["a photo of a temple", "a photo of a fort or a palace", "a photo of a historic monument", "a photo of a church or a mosque"],
  animals: ["a photo of an animal", "a photo of a dog", "a photo of a cow", "a photo of birds", "a photo of wildlife"],
  transport: ["a photo of a car on the road", "a photo of a train", "a photo of the view from an airplane window", "a photo of a bus", "a photo of a motorbike"],
  stay: ["a photo of a hotel room", "a photo of a bedroom", "a photo of a resort swimming pool", "a photo of a cosy homestay"],
  night: ["a photo of a party at night", "a photo of city lights at night", "a photo of a bonfire", "a photo of a concert"],
  documents: ["a photo of a ticket", "a screenshot of a phone", "a photo of a document or a receipt", "a photo of a paper map"],
};

const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const tokenizer = await AutoTokenizer.from_pretrained(MODEL, { revision: REVISION });
const text = await SiglipTextModel.from_pretrained(MODEL, { revision: REVISION, dtype: "q8" });
const labels = {};
for (const [key, prompts] of Object.entries(PROMPTS)) {
  const inputs = tokenizer(prompts, { padding: "max_length", truncation: true });
  const { pooler_output } = await text(inputs);
  const dims = pooler_output.dims[1];
  const rows = prompts.map((_, i) => unit(Array.from(pooler_output.data.slice(i * dims, (i + 1) * dims))));
  labels[key] = unit(rows[0].map((_, d) => rows.reduce((s, r) => s + r[d], 0) / rows.length)).map((x) => Math.round(x * 1e5) / 1e5);
}
writeFileSync(new URL("../src/lib/smartAlbums/sceneLabels.json", import.meta.url), JSON.stringify({ model: MODEL, revision: REVISION, labels }));
console.log("wrote", Object.keys(labels).length, "labels");

// Optional check on sample images: which scene each lands in, and how sure.
if (process.argv.length > 2) {
  const processor = await AutoProcessor.from_pretrained(MODEL, { revision: REVISION });
  const vision = await SiglipVisionModel.from_pretrained(MODEL, { revision: REVISION, dtype: "q8" });
  for (const file of process.argv.slice(2)) {
    const image = await RawImage.read(file);
    const { pooler_output } = await vision(await processor(image));
    const e = unit(Array.from(pooler_output.data));
    const scores = Object.entries(labels).map(([k, v]) => [k, v.reduce((s, x, i) => s + x * e[i], 0)]).sort((a, b) => b[1] - a[1]);
    console.log(file.split(/[\/]/).pop(), scores.slice(0, 3).map(([k, s]) => `${k} ${s.toFixed(3)}`).join(" | "));
  }
}
