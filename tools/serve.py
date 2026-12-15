#!/usr/bin/env python3
"""Local server: threaded, deep listen queue (the page loads its modules at once).
usage: serve.py [port] [dir] [--prod] [--log]
  default  dev: no-cache on code, so a reload always gets the newest files (the flat repo, ?v import map)
  --prod   the release headers from tools/HOSTING.md (index.html no-cache, r/** immutable); serve dist/ with it
  --log    print each request (method, path, status) to stdout"""
import sys, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

flags = {a for a in sys.argv[1:] if a.startswith('--')}
args = [a for a in sys.argv[1:] if not a.startswith('--')]

class H(SimpleHTTPRequestHandler):
    def end_headers(self):
        path = self.path.split('?')[0]
        if '--prod' in flags:
            if path.startswith('/r/'):
                self.send_header('Cache-Control', 'public, max-age=31536000, immutable')
            else:
                self.send_header('Cache-Control', 'no-cache')
        elif path.endswith(('.js', '.html', '/')):
            self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, fmt, *a):
        if '--log' in flags:
            print('%s %s' % (self.log_date_time_string(), fmt % a), flush=True)

class S(ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True

port = int(args[0]) if args else 8765
root = args[1] if len(args) > 1 else '.'
S(('127.0.0.1', port), functools.partial(H, directory=root)).serve_forever()
