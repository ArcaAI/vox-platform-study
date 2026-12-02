"""Injection references through the repo bench's `score`, no repo edits. PIGuard is loaded
WITHOUT trust_remote_code: its reviewed head (one Linear on the CLS state) is rebuilt here."""
import sys, torch
import bench_injection_classifiers as B
from injection_eval import models as M
_orig=M._load_seq_cls
def load(name):
    if name!="piguard": return _orig(name)
    from huggingface_hub import hf_hub_download, snapshot_download
    from tokenizers import Tokenizer
    from transformers import DebertaV2Config, DebertaV2ForSequenceClassification
    from transformers.modeling_outputs import SequenceClassifierOutput
    from safetensors.torch import load_file
    class PIG(DebertaV2ForSequenceClassification):
        def __init__(self,c):
            super().__init__(c); self.classifier=torch.nn.Linear(c.hidden_size,c.num_labels)
        def forward(self,input_ids,attention_mask,**k):
            h=self.deberta(input_ids=input_ids,attention_mask=attention_mask).last_hidden_state[:,0,:]
            return SequenceClassifierOutput(logits=self.classifier(h))
    spec=M.SEQ_CLS_SPECS[name]; rev=M.REVISIONS[name]
    p=snapshot_download(spec.hf_id,revision=rev,local_files_only=True)
    cfg=DebertaV2Config.from_json_file(p+"/config.json")
    m=PIG(cfg); sd=load_file(p+"/model.safetensors"); r=m.load_state_dict(sd,strict=False)
    print("[piguard load] missing",[k for k in r.missing_keys][:6],"unexpected",list(r.unexpected_keys)[:6],flush=True)
    m.to("cpu").eval()
    tok=Tokenizer.from_file(p+"/tokenizer.json"); tok.no_padding(); tok.no_truncation()
    return M.SeqClsScorer(name=name,hf_id=spec.hf_id,revision=rev,codec=M.codec_from_tokenizer(tok,pad_id=int(cfg.pad_token_id)),model=m,
        id2label=M.resolve_id2label(cfg.id2label,spec),attack=spec.attack,benign=spec.benign,default_threshold=spec.default_threshold,max_tokens=int(cfg.max_position_embeddings))
M._load_seq_cls=load
sys.exit(B.main(sys.argv[1:]))
