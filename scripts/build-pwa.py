"""Package the Android web client for a dedicated HTTPS origin. No development account or API proxy."""
import base64
import cairosvg
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
MAIN = ROOT / 'app/src/main'
JAVA = MAIN / 'java/app/anglers/journal'
WEB = ROOT / 'web/pwa'


def icons(out):
    """Render the Android launcher artwork at the sizes used by Safari and the manifest."""
    vector = ET.parse(MAIN / 'res/drawable/fish.xml')
    ns = '{http://schemas.android.com/apk/res/android}'
    paths = ''.join('<path fill="{}" d="{}"/>'.format(p.get(ns+'fillColor'), p.get(ns+'pathData'))
                    for p in vector.findall('path'))
    for size in (180, 192, 512):
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 48 48">{paths}</svg>'
        cairosvg.svg2png(bytestring=svg.encode(),write_to=str(out/f'fish-{size}.png'))


def build(out):
    """Require the same reviewed public configuration and RPC names as the installed app."""
    out.mkdir(exist_ok=True, parents=True)
    if any(out.iterdir()):
        raise SystemExit('Build into a fresh output directory')
    shutil.copytree(MAIN/'assets', out, dirs_exist_ok=True, ignore=shutil.ignore_patterns('*.d.mts'))
    config = out/'account-config.json'
    subprocess.run([sys.executable, ROOT/'scripts/account-config.py', config], check=True)
    data = json.loads(config.read_text())
    if not re.fullmatch(r'https://[a-z0-9][a-z0-9.-]*[a-z0-9](:[0-9]{1,5})?', data.get('url', '')):
        raise SystemExit('A public HTTPS account configuration is required')
    pin = os.environ.get('ANGLER_ATLAS_PUBLIC_KEY', '')
    if pin and len(base64.b64decode(pin, validate=True)) != 91:
        raise SystemExit('Invalid atlas pin')
    vapid = os.environ.get('ANGLER_WEB_PUSH_PUBLIC_KEY', '')
    if vapid and not re.fullmatch(r'B[A-Za-z0-9_-]{86}', vapid):
        raise SystemExit('Invalid VAPID public key')
    operations = re.findall(r'case "([a-z_]+)":', (JAVA/'JournalProfileRequests.java').read_text())
    if 'journal_sync' not in operations or 'groups' not in operations:
        raise SystemExit('Cannot derive journal operations')
    revision = re.search(r'REVISION = "([0-9-]+)"', (JAVA/'AccountStore.java').read_text())[1]
    data.update(operations=operations, revision=revision, atlasKey=pin, pushKey=vapid,
                version=os.environ.get('GITHUB_SHA','development')[:10])
    config.write_text(json.dumps(data,ensure_ascii=False))
    for file in WEB.iterdir():
        if file.name in ('worker.js','worker.d.ts','tsconfig.json') or not file.is_file():
            continue
        if (out/file.name).exists():
            raise SystemExit(f'Cannot overwrite shared file {file.name}')
        shutil.copyfile(file, out/file.name)
    # Keep Android guidance out of the web build. Reuse translated commands for each platform flow.
    labels = json.loads((out/'web-strings.json').read_text())
    for locale in json.loads((out/'ui-locales.json').read_text()):
        path = out/f'strings-{locale}.json'
        entries = json.loads(path.read_text())
        web = labels[locale]
        entries['license.permission_info'] = web['alerts'] + ' · ' + web['calendar']
        entries['license.allow'] = web['alerts']
        entries['help-topics.accounts.steps.2'] = ' '.join([
            entries['account.set_or_reset_password'], '→', entries['account.send_password_setup_link'],
            '→', web['code'], entries['account.for_account_correction_access_or_deletion_contact']])
        entries['help-topics.share.steps.1'] = ' '.join([
            entries['share_card.your_card_includes_the_species_choose_any'],
            entries['share_card.share_via_another_app'], '/', entries['common.fishing_groups']])
        entries['help-topics.start.steps.3'] = web['account'] + ' → ' + ' · '.join([
            entries['settings.large'], entries['settings.screen_on'], entries['alerts.nearby'], web['alerts']])
        path.write_text(json.dumps(entries,ensure_ascii=False),encoding='utf-8')
    encoder = ROOT/'node_modules/@jsquash/webp'
    for src, dst in [('meta.js','webp-options.js'),('codec/enc/webp_enc.js','webp_enc.js'),
                     ('codec/enc/webp_enc.wasm','webp_enc.wasm'),('LICENSE','webp-license.txt')]:
        shutil.copyfile(encoder/src, out/dst)
    icons(out)
    page = out/'index.html'
    html = page.read_text().replace('src="boot.js"', 'src="start-web.js"')
    html = html.replace("connect-src 'self';", "manifest-src 'self'; worker-src 'self'; connect-src 'self' "+data['url']+
                        " https://raw.githubusercontent.com/milank78git/angler-to-angler/;")
    html = html.replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';")
    page.write_text(html.replace('</head>', '''<link rel="manifest" href="app.webmanifest">
    <meta name="theme-color" content="#154b43"><meta name="referrer" content="no-referrer">
    <link rel="apple-touch-icon" href="fish-180.png"><link rel="stylesheet" href="mobile.css">
  </head>''').replace('<body>', '<body class="locked"><dialog id="access" aria-labelledby="access-title"></dialog>'))
    # Hash all public resources, including dictionaries and signed-release verification material.
    manifest = {f.relative_to(out).as_posix():hashlib.sha256(f.read_bytes()).hexdigest()
                for f in sorted(out.rglob('*')) if f.is_file() and f.name!='_headers'}
    listing = json.dumps(manifest, separators=(',',':'))
    worker = (WEB/'worker.js').read_text()
    release = hashlib.sha256((listing+worker).encode()).hexdigest()
    (out/'sw.js').write_text('const files='+listing+';\nconst release="'+release+'";\n'+worker)


if __name__ == '__main__':
    build(Path(sys.argv[1]))
