"""Submit one signed Angler-to-Angler bundle in an atomic Google Play edit."""
import hashlib
import json
import os
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

HOST = 'https://androidpublisher.googleapis.com'
EDITS = '/androidpublisher/v3/applications/app.anglers.journal/edits'


def request(method, path, body=None):
    media = isinstance(body, bytes)
    headers = {'Authorization': 'Bearer ' + os.environ['PLAY_ACCESS_TOKEN']}
    if body is not None:
        headers['Content-Type'] = 'application/octet-stream' if media else 'application/json'
    data = body if media or body is None else json.dumps(body).encode()
    with urlopen(Request(HOST + path, data=data, method=method, headers=headers), timeout=180) as response:
        return json.loads(response.read() or b'{}')


def publish(bundle, version, tag, track):
    if not track or track != track.strip():
        raise ValueError('Set the repository variable GOOGLE_PLAY_TRACK to the exact Play Console track ID')
    edit = EDITS + '/' + quote(request('POST', EDITS, {})['id'], safe='')
    target = edit + '/tracks/' + quote(track, safe='')
    try:
        releases = request('GET', target).get('releases', [])
        for release in releases:
            codes = [int(code) for code in release.get('versionCodes', [])]
            if any(code > version for code in codes):
                raise ValueError(f'{track} already contains a newer version')
            if release['status'] != 'completed':
                raise ValueError(f'Finish or discard the existing {release["status"]} release in {track} first')
        if any(str(version) in entry.get('versionCodes', []) for entry in releases):
            print(f'Version {version} is already released on {track}.')
            return

        digest = hashlib.sha256(bundle).hexdigest()
        existing = next((item for item in request('GET', edit + '/bundles').get('bundles', [])
                         if int(item['versionCode']) == version), None)
        if existing is None:
            existing = request('POST', '/upload' + edit + '/bundles?uploadType=media', bundle)
        if int(existing['versionCode']) != version or existing['sha256'] != digest:
            raise ValueError('Play bundle does not match the signed artifact. For an existing version, '
                             'promote the tested bundle in Play Console or publish a new release tag.')
        request('PUT', target, {'track': track, 'releases': [
            {'name': tag, 'versionCodes': [str(version)], 'status': 'completed'}
        ]})
        request('POST', edit + ':commit')
        edit = None
        print(f'Submitted {tag} ({version}) to {track} for Google Play processing.')
    finally:
        if edit is not None:
            try:
                request('DELETE', edit)
            except OSError as error:
                print(f'Could not discard the edit: {error}', file=sys.stderr)


if __name__ == '__main__':
    try:
        publish(Path(sys.argv[1]).read_bytes(), int(os.environ['VERSION_CODE']),
                os.environ['RELEASE_TAG'], os.environ['PLAY_TRACK'])
    except HTTPError as error:
        raise SystemExit(f'Google Play HTTP {error.code}: {error.read().decode(errors="replace")}') from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
