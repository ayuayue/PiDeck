"""PiDeck REST example. Python 3.9+, standard library only. See README.md."""
import http.client
import json
import os
import re
import socket
import sys
import time
from contextlib import contextmanager
from urllib.parse import urlencode


@contextmanager
def connect(port, path, headers, body=None):
    # Direct loopback connection; no redirects, environment proxies or cookies.
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=25)
    try:
        conn.request('POST' if body else 'GET', '/api/v1/' + path, body, headers)
        with conn.getresponse() as response:
            if response.status != 200:
                sys.exit(f'PiDeck HTTP {response.status}')
            yield response
    finally:
        conn.close()


def snapshots(response):
    # PiDeck sends one JSON data line per snapshot. Commit only on a blank line.
    data = None
    for line in response:
        if line.startswith(b'data:'):
            data = line[5:]
        elif line in (b'\n', b'\r\n') and data is not None:
            yield json.loads(data)
            data = None


def watch(port, path, headers, ids):
    last, retries = None, 0
    while True:
        start, received = time.monotonic(), False
        try:
            with connect(port, path, headers) as response:
                if response.headers.get_content_type() != 'text/event-stream':
                    sys.exit('Expected a PiDeck event stream.')
                for receipt in snapshots(response):
                    if not isinstance(receipt, dict) or any(receipt.get(k) != v for k, v in ids.items()):
                        sys.exit('Unexpected delegation receipt.')
                    status = receipt.get('status')
                    terminal = status in ('done', 'failed', 'cancelled', 'rejected')
                    if not terminal and status not in ('pending', 'running'):
                        sys.exit('Unexpected delegation receipt.')
                    received = True
                    if status != last:
                        print(json.dumps(receipt), flush=True)
                    if terminal:
                        return
                    last = status
        except (ConnectionResetError, ConnectionAbortedError, socket.timeout, http.client.IncompleteRead):
            pass
        # Healthy 210s connections don't spend the budget for consecutive short failures.
        if received and time.monotonic() - start >= 60:
            retries = 0
        if retries == 3:
            sys.exit('Watch interrupted. Run status or watch again with the same IDs.')
        time.sleep(0.5 * 2 ** retries)
        retries += 1


def main(action='projects', project_id=None, request_id=None):
    address = re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})/api/v1/?', os.getenv('PIDECK_API', ''))
    if not address or int(address[1]) > 65535:
        sys.exit('Copy the local /api/v1 URL into PIDECK_API.')
    token = os.getenv('PIDECK_TOKEN', '')
    if not token or re.search(r'\s', token):
        sys.exit('Set PIDECK_TOKEN without the Bearer prefix.')
    port = int(address[1])
    headers = {'Authorization': f'Bearer {token}', 'Accept': 'application/json'}
    body = None
    if action == 'projects' and project_id is None:
        path = 'projects?limit=100'
    elif action in ('delegate', 'status', 'watch', 'cancel') and project_id and request_id:
        args = {'projectId': project_id, 'requestId': request_id}
        path = 'delegations'
        if action == 'watch':
            headers['Accept'] = 'text/event-stream'
            return watch(port, path + '/events?' + urlencode(args), headers, args)
        if action == 'status':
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

    with connect(port, path, headers, body) as response:
        print(json.dumps(json.load(response)))


if __name__ == '__main__':
    if len(sys.argv) > 4:
        sys.exit('Too many arguments. Provide the task on stdin.')
    try:
        main(*sys.argv[1:])
    except (OSError, http.client.HTTPException, ValueError, KeyError):
        sys.exit('PiDeck connection or response error. Check the service and API URL.')
