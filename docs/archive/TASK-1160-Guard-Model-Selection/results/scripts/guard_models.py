"""Runtimes for the TASK-1160 guard benchmark. All expose the stock gliner2 call shape
(batch_classify_text / batch_extract_entities), so one scorer drives every model.

  stock   gliner2 1.3.2 from_pretrained (the production path) for the fastino checkpoints.
  uni     hivetrace ONNX folder: 4 onnxruntime sessions under stock gliner2 preprocessing and
          post-processing. No count_pred.onnx ships, so the entity count gate is fixed to 1.
  bi      hivetrace biencoder safetensors: stock gliner2 1.3.2 cannot express encoder_mode=bi, so
          this is a local reimplementation of the shared-encoder path (written after reading
          bogdanminko/GLiNER2@c7828c5, which is NOT installed or imported).
No trust_remote_code anywhere in this file.
"""
from __future__ import annotations
import json, os
from pathlib import Path
from types import SimpleNamespace
import torch
from torch import nn

HUB = Path(os.environ.get("HF_HOME", "/Volumes/aillusion/huggingface")) / "hub"
SNAP = {
    "joint": HUB/"models--fastino--GLiNER2-Guardrails-PII-Multi/snapshots/aad696b2f6815e3dfc2d95908129eea5ed598562",
    "gliguard": HUB/"models--fastino--gliguard-LLMGuardrails-300M/snapshots/7776816b54581f37b90dd2de12dbe13123229a9b",
    "privacy": HUB/"models--fastino--gliner2-privacy-filter-PII-multi/snapshots/1cb4166094dc58fa8d836429f060d6c95f62b495",
    "uni": HUB/"models--hivetrace--gliner-guard-uniencoder-onnx/snapshots/e779707910e7040b166c95cea52fd88b4b52e5e2",
    "bi": HUB/"models--hivetrace--gliner-guard-biencoder/snapshots/937f3c98c6008140ec88f67fc062f617d08c1905",
}
KIND = {"joint": "fastino", "gliguard": "fastino", "privacy": "fastino", "uni": "hivetrace", "bi": "hivetrace"}


def _base():
    from gliner2 import GLiNER2
    return GLiNER2


def _processor(path):
    from gliner2.processor import SchemaTransformer
    from transformers import AutoTokenizer
    tok = AutoTokenizer.from_pretrained(str(path))
    proc = SchemaTransformer(tokenizer=tok, token_pooling="first")
    want = json.loads((Path(path)/"gliner2_config.json").read_text())["special_tokens"] if (Path(path)/"gliner2_config.json").exists() else None
    if want:
        got = {t: tok.convert_tokens_to_ids(t) for t in want}
        assert got == want, (got, want)
    return proc


def load_onnx(threads: int):
    import onnxruntime as ort
    GLiNER2 = _base()
    path = SNAP["uni"]
    opts = ort.SessionOptions(); opts.intra_op_num_threads = threads; opts.inter_op_num_threads = 1
    sess = {n: ort.InferenceSession(str(path/"onnx"/f"{n}.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])
            for n in ("encoder", "classifier", "span_rep", "count_embed")}

    class Enc:
        def __call__(self, input_ids, attention_mask):
            out = sess["encoder"].run(None, {"input_ids": input_ids.numpy(), "attention_mask": attention_mask.numpy()})[0]
            return SimpleNamespace(last_hidden_state=torch.from_numpy(out))

    class Onnx(GLiNER2):
        def __init__(self):
            nn.Module.__init__(self)
            self.processor = _processor(path)
            self.max_width = json.loads((path/"gliner2_config.json").read_text())["max_width"]
            self._inference_collator = None
            self._dummy = nn.Parameter(torch.zeros(1), requires_grad=False)
            self.encoder = Enc()
            self.classifier = lambda x: torch.from_numpy(sess["classifier"].run(None, {"hidden_state": x.numpy()})[0])
            # no count_pred.onnx: count fixed to 1, as gliner2_onnx does
            self.count_pred = lambda x: torch.tensor([[0.0, 1.0]])
            self.count_embed = lambda e, n: torch.from_numpy(sess["count_embed"].run(None, {"label_embeddings": e.numpy()})[0]).unsqueeze(0)

        def compute_span_rep_batched(self, lst):
            out = []
            for t in lst:
                L, W = t.shape[0], self.max_width
                st = torch.arange(L).unsqueeze(1).expand(L, W)
                en = st + torch.arange(W).unsqueeze(0)
                bad = en >= L
                st = st.masked_fill(bad, 0).reshape(1, -1); en = en.masked_fill(bad, 0).reshape(1, -1)
                r = sess["span_rep"].run(None, {"hidden_states": t.unsqueeze(0).numpy(), "span_start_idx": st.numpy(), "span_end_idx": en.numpy()})[0]
                out.append({"span_rep": torch.from_numpy(r[0]).reshape(L, W, -1)})
            return out

    m = Onnx(); m.eval(); return m


class BilinearClassifier(nn.Module):
    def __init__(self, h, dropout=0.1):
        super().__init__()
        self.proj_text = nn.Linear(h, h*2); self.proj_label = nn.Linear(h, h*2)
        self.out_mlp = nn.Sequential(nn.Linear(h*3, h*2), nn.Dropout(dropout), nn.ReLU(), nn.Linear(h*2, 1))

    def forward(self, text_rep, label_rep):
        n, h = label_rep.shape
        tp = self.proj_text(text_rep).unsqueeze(0).expand(n, -1); lp = self.proj_label(label_rep)
        return self.out_mlp(torch.cat([tp[:, :h], lp[:, :h], tp[:, h:]*lp[:, h:]], dim=-1)).squeeze(-1)


def load_bi(threads: int):
    from gliner2.layers import CountLSTMv2, SpanRepLayer, create_mlp
    from safetensors.torch import load_file
    from transformers import AutoConfig, AutoModel
    GLiNER2 = _base()
    path = SNAP["bi"]
    cfg = json.loads((path/"config.json").read_text())
    assert cfg["encoder_mode"] == "bi" and cfg["cross_fuser_heads"] == 0 and cfg["schema_model_name"] is None
    D = cfg["schema_projection_dim"]

    class Bi(GLiNER2):
        def __init__(self):
            nn.Module.__init__(self)
            self.processor = _processor(path)
            self.max_width = cfg["max_width"]
            self._inference_collator = None
            self._schema_cache = {}
            self.encoder = AutoModel.from_config(AutoConfig.from_pretrained(str(path/"encoder_config/config.json")))
            self.encoder.resize_token_embeddings(len(self.processor.tokenizer))
            hid = self.encoder.config.hidden_size
            self.text_proj = nn.Linear(hid, D); self.schema_proj = nn.Linear(hid, D)
            self.span_rep = SpanRepLayer(span_mode="markerV0", hidden_size=D, max_width=self.max_width, dropout=0.1)
            self.bi_classifier = BilinearClassifier(D)
            self.mlp_classifier = create_mlp(input_dim=D, intermediate_dims=[D*2], output_dim=1, dropout=0., activation="relu", add_layer_norm=False)
            self.count_pred = create_mlp(input_dim=D, intermediate_dims=[D*2], output_dim=20, dropout=0., activation="relu", add_layer_norm=False)
            self.count_embed = CountLSTMv2(hidden_size=D)
            self._cur = None
            object.__setattr__(self, "classifier", lambda e: self.bi_classifier(self._cur.mean(dim=0), e).unsqueeze(-1))

        def _sub(self, tok):
            p = self.processor
            return p._token_cache[tok] if tok in p._token_cache else p._tokenize_cached(tok)

        def _schema(self, lists):
            key = json.dumps(lists)
            if key in self._schema_cache:
                return self._schema_cache[key]
            p = self.processor
            sub, pos, cur = [], [[] for _ in lists], 0
            comb = []
            for s in lists:
                comb += s + [p.SEP_STRUCT]
            comb.pop()
            for t in comb:
                if t == p.SEP_STRUCT:
                    cur += 1; continue
                st = self._sub(t)
                if st and p.tokenizer.convert_tokens_to_ids(st[0]) in p._special_ids:
                    pos[cur].append(len(sub))
                sub += st
            ids = torch.tensor([p.tokenizer.convert_tokens_to_ids(sub)])
            out = self.schema_proj(self.encoder(input_ids=ids, attention_mask=torch.ones_like(ids)).last_hidden_state)[0]
            res = [[out[i] for i in ps] for ps in pos]
            self._schema_cache[key] = res
            return res

        def _extract_from_batch(self, batch, threshold, metadata_list, include_confidence, include_spans):
            p = self.processor
            rows, firsts = [], []
            for words in batch.text_tokens:
                sub, f = [], []
                for w in words:
                    st = self._sub(w)
                    if st:
                        f.append(len(sub))
                    sub += st
                rows.append(p.tokenizer.convert_tokens_to_ids(sub)); firsts.append(f)
            W = max(1, max(len(r) for r in rows))
            ids = torch.zeros(len(rows), W, dtype=torch.long); am = torch.zeros_like(ids)
            for i, r in enumerate(rows):
                ids[i, :len(r)] = torch.tensor(r, dtype=torch.long); am[i, :len(r)] = 1
            hs = self.text_proj(self.encoder(input_ids=ids, attention_mask=am).last_hidden_state)
            results = []
            for i in range(len(rows)):
                te = hs[i, torch.tensor(firsts[i], dtype=torch.long)]
                self._cur = te
                span = None
                if any(t != "classifications" for t in batch.task_types[i]) and te.numel() > 0:
                    span = self.compute_span_rep_batched([te])[0]
                results.append(self._extract_sample(
                    token_embs=te, schema_embs=self._schema(batch.schema_tokens_list[i]),
                    schema_tokens_list=batch.schema_tokens_list[i], task_types=batch.task_types[i],
                    text_tokens=batch.text_tokens[i], original_text=batch.original_texts[i],
                    schema=batch.original_schemas[i], start_mapping=batch.start_mappings[i],
                    end_mapping=batch.end_mappings[i], threshold=threshold, metadata=metadata_list[i],
                    include_confidence=include_confidence, include_spans=include_spans, span_info=span))
            return results

    m = Bi()
    sd = load_file(str(path/"model.safetensors"))
    sd = {("mlp_classifier."+k[len("classifier."):] if k.startswith("classifier.") else k): v for k, v in sd.items()}
    sd = {k: v for k, v in sd.items() if not k.startswith("schema_encoder.")}
    res = m.load_state_dict(sd, strict=False)
    m.load_report = {"missing": list(res.missing_keys), "unexpected": list(res.unexpected_keys)}
    m.eval(); return m


def load_stock(key: str):
    from gliner2 import GLiNER2
    m = GLiNER2.from_pretrained(str(SNAP[key]), map_location="cpu")
    m.to("cpu").eval(); return m


def load(key: str, threads: int):
    torch.set_num_threads(threads)
    if key == "uni":
        return load_onnx(threads)
    if key == "bi":
        return load_bi(threads)
    return load_stock(key)
