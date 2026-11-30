"""Check the exact public routes without sending account or invitation parameters to the host."""
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

BASE_URL = 'https://milank78git.github.io/angler-to-angler/'


class DirectResponse(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as temp:
        subprocess.run([sys.executable, Path(__file__).with_name('build-account-pages.py'), temp], check=True)
        pages = {route: (Path(temp) / route / 'index.html').read_bytes() for route in ('account', 'invite')}
        opener = urllib.request.build_opener(DirectResponse())
        # A successful Pages deployment can precede its CDN update.
        for attempt in range(6):
            try:
                for route, expected in pages.items():
                    with opener.open(BASE_URL + route + '/', timeout=15) as response:
                        if (response.status != 200 or response.headers.get_content_type() != 'text/html'
                                or response.read(len(expected) + 1) != expected):
                            break
                else:
                    break
            except OSError:
                pass
            if attempt < 5:
                time.sleep(10)
        else:
            sys.exit('A public account or invitation page is unavailable or differs from the reviewed build.')
    print('Project account and invitation pages are available and match the reviewed build.')
