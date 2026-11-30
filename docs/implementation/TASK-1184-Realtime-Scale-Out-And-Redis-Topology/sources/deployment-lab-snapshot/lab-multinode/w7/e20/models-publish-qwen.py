#!/usr/bin/env python3
"""TASK-1184 E-20 (owner 2026-11-23: "use LM Studio with Qwen3.5-2B ... download from huggingface
hf.co/unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL"): render a LAB-ONLY copy of out-of-band/hope-models-publish.yaml that publishes
ONLY Qwen3.5-2B UD-Q4_K_XL into s3://hope-models/qwen3.5-2b-gguf/<version>/ (the GGUF serving tier LM Studio links from).
Everything else in the manifest is emptied, so no other model is fetched or touched. The URL is commit-pinned and the
sha256 is the upstream LFS oid (HF API, 2026-11-23): file Qwen3.5-2B-UD-Q4_K_XL.gguf, 1 339 752 704 bytes, repo commit
f6d5376be1edb4d416d56da11e5397a961aca8ae, licence apache-2.0, arch qwen35. No token (public repo).
Pipe the output through w7/models-publish-lab.py for the lab placement (stage on lab-cpu-1 medisk).
usage: models-publish-qwen.py <hope-models-publish.yaml> > qwen.yaml"""
import sys, yaml
REV = 'f6d5376be1edb4d416d56da11e5397a961aca8ae'
FN = 'Qwen3.5-2B-UD-Q4_K_XL.gguf'
SHA = '0af96165ea615bea39a04118d63f0b6d35908aea850ee4a51aa6151d851b8b35'
out = []
for d in yaml.safe_load_all(open(sys.argv[1])):
    if d and d.get('kind') == 'ConfigMap' and d['metadata']['name'] == 'hope-models-publish':
        dd = d['data']
        dd['models.source.tsv'] = '# slug\trole\tformat\tquant\nqwen3.5-2b-gguf\tllm\tgguf\tud-q4-k-xl\n'
        dd['objects.tsv'] = ('# slug\tobject_role\turl\tfilename\tsha256\n'
                             f'qwen3.5-2b-gguf\tweights\thttps://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/{REV}/{FN}\t{FN}\t{SHA}\n')
        dd['hf.models.tsv'] = '# repo\trevision\tconsumer\tselected_by\n'
        dd['hf.objects.tsv'] = '# repo\trevision\tpath\tsha256\tbytes\n'
    out.append(d)
yaml.safe_dump_all(out, sys.stdout, sort_keys=False)
