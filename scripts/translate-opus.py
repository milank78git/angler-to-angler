"""Build offline regional-language UI drafts using the Apache-licensed OPUS-MT en-mul release.

Convert the original OPUS archive with CTranslate2's OpusMTConverter. Pass its int8 directory
and the release's SentencePiece files. Preserve human edits and reject changed numeric values.
"""
import argparse
import json
import re
import tempfile
from pathlib import Path
import ctranslate2
import sentencepiece

args = argparse.ArgumentParser()
args.add_argument('--model', type=Path, required=True)
args.add_argument('--tokenizers', type=Path, required=True)
args.add_argument('pairs', nargs='+', help='BCP47=OPUS language token, e.g. mt=mlt')
cfg = args.parse_args()
assets = Path(__file__).resolve().parents[1]/'app/src/main/assets'
translator = ctranslate2.Translator(str(cfg.model), device='cpu', intra_threads=6)
sp = sentencepiece.SentencePieceProcessor(model_file=str(cfg.tokenizers/'source.spm'))
target = sentencepiece.SentencePieceProcessor(model_file=str(cfg.tokenizers/'target.spm'))
vocab = set(json.loads((cfg.model/'shared_vocabulary.json').read_text()))
english_labels = json.loads((assets/'strings-en.json').read_text())
for pair in cfg.pairs:
    lang, model_code = pair.split('=')
    if lang not in json.loads((assets/'ui-locales.json').read_text()):
        raise ValueError('Unsupported app language: ' + lang)
    token = '>>'+model_code+'<<'
    if token not in vocab: raise ValueError(token)
    path = assets/('strings-'+lang+'.json')
    existing = json.loads(path.read_text()) if path.exists() else {}
    keys = sorted((s for s in english_labels if s not in existing),key=len)
    for i in range(0,len(keys),32):
        chunk = keys[i:i+32]
        texts = [english_labels[key] for key in chunk]
        inputs = [[token]+sp.encode(s.strip(), out_type=str) for s in texts]
        results = translator.translate_batch(inputs,beam_size=2,max_decoding_length=min(215,max(map(len,inputs))*2+12),repetition_penalty=1.1)
        for key,original,res in zip(chunk,texts,results):
            value = target.decode(res.hypotheses[0]).strip()
            if not value or any(c in value for c in '<>') or sorted(re.findall(r'\d+',original)) != sorted(re.findall(r'\d+',value)): continue
            if sorted(re.findall(r"\{\w+\}", original)) != sorted(re.findall(r"\{\w+\}", value)): continue
            existing[key] = (' ' if original.startswith(' ') else '')+value+(' ' if original.endswith(' ') else '')
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as tmp:
        temporary = Path(tmp.name)
    try:
        temporary.write_text(json.dumps(existing, ensure_ascii=False, sort_keys=True, indent=1) + '\n', encoding='utf-8')
        temporary.chmod(path.stat().st_mode & 0o777 if path.exists() else 0o644)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    print(lang,len(existing),flush=True)
