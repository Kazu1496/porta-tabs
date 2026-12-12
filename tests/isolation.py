"""Run against a dedicated local geckodriver with Firefox 140 ESR."""
import base64
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

root = Path(__file__).resolve().parents[1]
driver = 'http://127.0.0.1:' + str(int(os.getenv('DRIVER_PORT', '4444')))


def request(path, data=None, method=None):
    body = None if data is None else json.dumps(data).encode()
    req = Request(driver + path, body, {'Content-Type': 'application/json'}, method=method)
    try:
        with urlopen(req, timeout=40) as result:
            return json.load(result)['value']
    except HTTPError as err:
        raise RuntimeError(err.read().decode()) from err


def call(path, *args):
    return request('/session/' + sid + '/' + path, *args)


def js(script, *args):
    return call('execute/sync', dict(script=script, args=args))


def handles():
    return call('window/handles')


def switch(handle):
    call('window', {'handle': handle})


def wait(predicate):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.1)
    raise AssertionError('Timed out: ' + str(js('return document.body.innerText')))


def click(selector):
    js('document.querySelector(arguments[0]).click()', selector)


def cards(selector='article'):
    return js('return document.querySelectorAll(arguments[0]).length', selector)


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b'<html>Porta isolation test</html>')


def open_tab(selector):
    switch(dashboard)
    before = set(handles())
    click(selector)
    wait(lambda: len(set(handles()) - before) == 1)
    handle, = set(handles()) - before
    switch(handle)
    call('url', {'url': url})
    return handle


def read():
    return js('return [document.cookie, localStorage.account]')


def write(value):
    js('document.cookie="user="+arguments[0]+"; path=/"; localStorage.account=arguments[0]', value)


def close(handle):
    switch(handle)
    call('window', None, 'DELETE')
    switch(dashboard)


def run():
    wait(lambda: cards() == 6)
    if os.getenv('SCREENSHOT'):
        (root / 'docs' / 'dashboard.png').write_bytes(base64.b64decode(call('screenshot')))
    a = open_tab('#new')
    write('alice')
    b = open_tab('#new')
    assert read() == ['', None]
    write('bob')
    switch(a)
    assert read() == ['user=alice', 'alice']
    switch(b)
    assert read() == ['user=bob', 'bob']
    print('Cookie and localStorage isolation OK')
    switch(dashboard)
    wait(lambda: cards('.persist') == 2)
    click('.persist')
    js("document.querySelector('#name').value='Alice';"
       "document.querySelector('#url').value='https://example.com/'")
    click('#form .primary')
    wait(lambda: cards('.persist') == 1)
    close(b)
    wait(lambda: cards('.persist') == 0)
    close(a)
    wait(lambda: cards('.live') == 0)
    open_tab('article:last-child .open')
    assert read() == ['user=alice', 'alice']
    print('Save and reopen OK')
    switch(dashboard)
    wait(lambda: cards('.live') == 1)
    click('article:last-child .more')
    click('article:last-child .remove')
    click('#confirm')
    wait(lambda: len(handles()) == 2 and cards() == 6)
    c = open_tab('#new')
    assert read() == ['', None]
    close(c)
    wait(lambda: cards() == 6)
    print('Delete and temporary cleanup OK')
    click('#list')
    click('.star')
    wait(lambda: cards('.star.on') == 1)
    click('nav button:nth-child(2)')
    assert cards() == 1
    click('.star')
    wait(lambda: cards() == 0)
    click('nav button')
    click('#grid')
    click('#password')
    assert js("return document.querySelector('#info').open")
    print('Favorites, list and 1Password dialog OK')


if __name__ == '__main__':
    opts = {'args': ['-headless']}
    if os.getenv('FIREFOX_BIN'):
        opts['binary'] = str(Path(os.environ['FIREFOX_BIN']).resolve())
    sid = request('/session', {'capabilities': {'alwaysMatch': {
        'moz:firefoxOptions': opts}}})['sessionId']
    try:
        with HTTPServer(('127.0.0.1', 0), Site) as site:
            Thread(target=site.serve_forever, daemon=True).start()
            url = 'http://127.0.0.1:%d/' % site.server_port
            call('window/rect', {'width': 1400, 'height': 1000})
            call('moz/addon/install', {'path': str(root / 'dist' / 'Porta.zip'), 'temporary': True})
            wait(lambda: len(handles()) == 2)
            dashboard = handles()[-1]
            switch(dashboard)
            wait(lambda: call('url').startswith('moz-extension://'))
            run()
    finally:
        request('/session/' + sid, method='DELETE')
