"""PiDeck REST example. Python 3.9+, standard library only. See README.md."""
import http.client
import json
import os
import re
import sys
from urllib.parse import urlencode


def watch(response):
    # One JSON data line per snapshot. Ignore heartbeat comments and blank lines.
    for line in response:
        if not line.startswith(b'data:'):
            continue
        receipt = json.loads(line[5:])
        print(json.dumps(receipt), flush=True)
        if receipt['status'] in ('done', 'failed', 'cancelled', 'rejected'):
            return
    sys.exit('Stream ended early. Run status or watch again with the same IDs.')


def main(action='projects', project_id=None, request_id=None):
    address = re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})/api/v1/?', os.getenv('PIDECK_API', ''))
    if not address or int(address[1]) > 65535:
        sys.exit('Copy the local /api/v1 URL into PIDECK_API.')
    token = os.getenv('PIDECK_TOKEN', '')
    if not token or re.search(r'\s', token):
        sys.exit('Set PIDECK_TOKEN without the Bearer prefix.')
    headers = {'Authorization': f'Bearer {token}', 'Accept': 'application/json'}
    body = None
    if action == 'projects' and project_id is None:
        path = 'projects?limit=100'
    elif action in ('delegate', 'status', 'watch', 'cancel') and project_id and request_id:
        args = {'projectId': project_id, 'requestId': request_id}
        path = 'delegations'
        if action in ('status', 'watch'):
            if action == 'watch':
                path += '/events'
                headers['Accept'] = 'text/event-stream'
            path += '?' + urlencode(args)
        else:
            if action == 'cancel':
                path += '/cancel'
            else:
                if sys.stdin.isatty():
                    sys.exit('Provide a UTF-8 task on stdin.')
                args['message'] = sys.stdin.buffer.read().decode('utf-8-sig')
            headers['Content-Type'] = 'application/json'
            body = json.dumps(args, ensure_ascii=False).encode('utf-8')
    else:
        sys.exit('Usage: projects | (delegate|status|watch|cancel) PROJECT_ID REQUEST_ID')

    # Direct loopback connection; no redirects, environment proxies or cookies.
    conn = http.client.HTTPConnection('127.0.0.1', int(address[1]), timeout=25)
    try:
        conn.request('POST' if body else 'GET', '/api/v1/' + path, body, headers)
        with conn.getresponse() as response:
            if response.status != 200:
                sys.exit(f'PiDeck HTTP {response.status}')
            if action == 'watch':
                watch(response)
            else:
                print(json.dumps(json.load(response)))
    finally:
        conn.close()


if __name__ == '__main__':
    if len(sys.argv) > 4:
        sys.exit('Too many arguments. Provide the task on stdin.')
    try:
        main(*sys.argv[1:])
    except (OSError, http.client.HTTPException, ValueError, KeyError):
        sys.exit('PiDeck connection or response error. Check the service and API URL.')
