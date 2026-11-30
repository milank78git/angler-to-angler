"""Generate a self-contained Pages handoff. No runtime origin, package or destination comes from the URL."""
import argparse
import base64
import hashlib
import html
import json
from pathlib import Path
from account_notices import deployment_notices

ROOT = Path(__file__).resolve().parents[1]
PILOT = 'app.anglers.journal'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
parser.add_argument('--preview', action='store_true', help='Use exclusively with a local Android preview fixture')
parser.add_argument('--account-config', type=Path, help='Packaged public deployment notices')
args = parser.parse_args()
notices = deployment_notices(json.loads(args.account_config.read_bytes())) if args.account_config else {}
package = PILOT + ('.preview' if args.preview else '')
script = (ROOT / 'web/account/handoff.js').read_text()
style = ('html{font:110%/1.55 system-ui,sans-serif;color:#19362f;background:#f6f7f1}'
         'main{max-width:32rem;margin:7vh auto;padding:1.2rem}h1{line-height:1.15}'
         'a{display:inline-block;padding:.65rem 1rem;background:#155447;color:white;border-radius:.5rem}'
         '[hidden]{display:none}a:focus-visible{outline:3px solid #ba6000;outline-offset:4px}')


def digest(text):
    return base64.b64encode(hashlib.sha256(text.encode()).digest()).decode('ascii')


policy = (f"default-src 'none'; base-uri 'none'; form-action 'none'; "
          f"script-src 'sha256-{digest(script)}'; style-src 'sha256-{digest(style)}'")
page = ['<!doctype html><html lang="en"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow">',
        f'<meta http-equiv="Content-Security-Policy" content="{policy}">',
        f'<meta name="android-package" content="{package}"><title>Angler to Angler</title>',
        f'<style>{style}</style></head><body><main>']
for locale in ('en', 'cs'):
    pack = json.loads((ROOT / 'app/src/main/assets' / f'strings-{locale}.json').read_bytes())
    title, action, help_text = [html.escape(pack[key]) for key in (
        'account.pages_title', 'account.pages_open', 'account.browser_return')]
    page.append(f'<section lang="{locale}"><h1>{title}</h1><a hidden>{action}</a><p>{help_text}</p></section>')
page.append(f'</main><script>{script}</script></body></html>')
folder = args.output / 'account'
folder.mkdir(parents=True, exist_ok=True)
(folder / 'index.html').write_text('\n'.join(page))
# The project home also provides the account instructions, with no forced redirect.
(args.output / 'index.html').write_text('\n'.join(page))

# Invitations stay in the fragment and are handed to a fixed Android package.
invite_script = (ROOT / 'web/account/invite.js').read_text()
invite_style = (style + 'code{display:block;overflow-wrap:anywhere;user-select:all}'
                'button{font:inherit;padding:.65rem 1rem;border:1px solid #155447;border-radius:.5rem;'
                'background:white;color:#155447;cursor:pointer}'
                'button:focus-visible{outline:3px solid #ba6000;outline-offset:4px}')
invite_policy = policy.replace(digest(script), digest(invite_script)).replace(digest(style), digest(invite_style))
invite_page = ['<!doctype html><html lang="en"><head><meta charset="utf-8">',
               '<meta name="viewport" content="width=device-width, initial-scale=1">',
               '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow">',
               f'<meta http-equiv="Content-Security-Policy" content="{invite_policy}">',
               f'<meta name="android-package" content="{package}"><title>Angler to Angler</title>',
               f'<style>{invite_style}</style></head><body><main>']
for locale in ('en', 'cs'):
    messages = json.loads((ROOT / 'app/src/main/assets' / f'strings-{locale}.json').read_bytes())
    invite_page.append(f'<section lang="{locale}"><h1>{html.escape(messages["groups.invite_page_title"])}</h1>'
                       f'<p data-invite-invalid>{html.escape(messages["groups.invite_page_missing"])}</p>'
                       f'<div data-invite-valid hidden><a data-open-app hidden>{html.escape(messages["account.pages_open"])}</a>'
                       f'<p>{html.escape(messages["groups.invite_page_help"])}</p>'
                       '<p><code data-invite-code></code></p>'
                       f'<button type="button" data-copy-code data-copied="{html.escape(messages["groups.invite_code_copied"])}" '
                       f'data-copy-failed="{html.escape(messages["groups.invite_copy_failed"])}">'
                       f'{html.escape(messages["groups.copy_invite_code"])}</button>'
                       '<p data-copy-status role="status" aria-live="polite"></p>'
                       f'<p>{html.escape(messages["groups.the_code_lasts_24_hours_a_new"])}</p></div></section>')
invite_page.append(f'</main><script>{invite_script}</script></body></html>')
invite_dir = args.output / 'invite'
invite_dir.mkdir(exist_ok=True)
(invite_dir / 'index.html').write_text('\n'.join(invite_page))

# The store requires public, directly accessible privacy and account deletion information.
for route in ("terms", "privacy", "delete-account"):
    sections = []
    for locale in ("en", "cs"):
        assets = ROOT / "app/src/main/assets"
        messages = json.loads((assets / f"strings-{locale}.json").read_bytes())
        paragraphs = []
        if route in ("terms", "privacy"):
            names = ("privacy", "optional-profile") if route == "privacy" else ("terms",)
            paragraphs = [part for name in names for part in
                          (assets / f"{name}-{locale}.txt").read_text().strip().split("\n\n")]
            title = paragraphs.pop(0)
            if route == "privacy":
                paragraphs.append(messages["retention.policy"])
                if notices.get(locale):
                    paragraphs.append(notices[locale])
        else:
            title = messages["store.delete-account"]
            paragraphs = [messages["store.deletion_steps"], messages["store.deletion_scope"]]
        sections.append(f'<section lang="{locale}"><h1>{html.escape(title)}</h1>' +
                        ''.join('<p>'+html.escape(p)+'</p>' for p in paragraphs) +
                        '<a href="mailto:info@horistum.com">info@horistum.com</a></section>')
    dest = args.output / route
    dest.mkdir(exist_ok=True)
    (dest / "index.html").write_text('<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Angler to Angler</title>'
        '<style>'+style+'</style></head><body><main>'+''.join(sections)+'</main></body></html>')
