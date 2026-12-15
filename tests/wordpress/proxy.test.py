# Tests the plugin's Gemini proxy (includes/proxy.php) against a fake Google, outside WordPress.
# From this folder:
#   PHP_CLI_SERVER_WORKERS=4 php -S 127.0.0.1:8901 fake-google.php &
#   PHP_CLI_SERVER_WORKERS=4 php -S 127.0.0.1:8902 proxy-harness.php &
#   python3 proxy.test.py
import json, socket, threading, time, urllib.request
base = 'http://127.0.0.1:8902/'
body = json.dumps({'contents': [{'role': 'user', 'parts': [{'text': 'x' * (9 * 1024 * 1024)}]}]}).encode()
def post(query, data=body, timeout=120):
    t = time.time()
    with urllib.request.urlopen(urllib.request.Request(base + '?' + query, data=data, method='POST'), timeout=timeout) as r:
        raw = r.read()
        return r.status, raw, time.time() - t
ok = lambda name, cond: print(('ok   ' if cond else 'FAIL ') + name)

# 1. A slow answer: spaces while waiting, then Google's JSON untouched.
status, raw, took = post('max=2&target=delay%3D12')
reply = json.loads(raw)
parts = reply['candidates'][0]['content']['parts']
ok('streamed answer parses as Google sent it', status == 200 and len(parts) == 2 and len(parts[1]['inlineData']['data']) > 8_000_000)
ok('keep-alive space sent while waiting', raw[:1] == b' ')
# 2. Google's errors pass through in the body.
status, raw, _ = post('max=2&target=status%3D429')
err = json.loads(raw)['error']
ok('Google error passed through', status == 200 and err['code'] == 429 and 'credits' in err['message'])
# 3. Google unreachable.
status, raw, _ = post('max=2&port=8999')
err = json.loads(raw)['error']
ok('unreachable reported as 502 in the body', err['code'] == 502 and 'could not be reached' in err['message'])
# 4. Slots: with one slot, a second request while the first runs is answered busy at once.
results = {}
t1 = threading.Thread(target=lambda: results.setdefault('first', post('max=1&target=delay%3D6')))
t1.start(); time.sleep(1.5)
try:
    post('max=1&target=delay%3D1')
    results['second'] = 'ran'
except urllib.error.HTTPError as e:
    results['second'] = e.code
t1.join()
ok('second request answered busy (503) while the only slot is taken', results['second'] == 503)
ok('first request still completed', results['first'][0] == 200)
status, _, _ = post('max=1&target=delay%3D0')
ok('slot free again afterwards', status == 200)
# 5. Closing the tab: the client goes away, the proxy drops the request to Google.
open('proxy.log', 'a').write('--- abort test\n')
s = socket.create_connection(('127.0.0.1', 8902))
s.sendall(b'POST /?max=2&target=delay%3D40 HTTP/1.1\r\nHost: x\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}')
time.sleep(2); s.close()
time.sleep(14)
log = open('proxy.log').read().split('--- abort test\n')[1]
print('   proxy log after the tab closed:', log.strip())
ok('proxy stopped soon after the client left', 'aborted' in log)
