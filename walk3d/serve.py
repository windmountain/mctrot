"""Serves the 3D walk. Usage: python3 serve.py [port] [address]

Like `python3 -m http.server`, but browsers must check every file for changes.
Without that they mix old files with new ones after an edit or a bake.
"""
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


os.chdir(os.path.dirname(os.path.abspath(__file__)))
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8010
ThreadingHTTPServer((sys.argv[2] if len(sys.argv) > 2 else "", port), Handler).serve_forever()
