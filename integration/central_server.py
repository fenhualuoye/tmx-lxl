"""Run on an internal host with the TMX model. Process pairs in memory only."""
import hmac
import ipaddress
import json
import os
import ssl
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tmx_worker import process
import local_ner

MAX = 512 * 1024
inference = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, value=None):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != "/v1/sanitize":
            return self.reply(404)
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(),
                                   self.server.authorization):
            return self.reply(401)
        if self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers:
            return self.reply(400)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX:
                return self.reply(413)
            pair = json.loads(self.rfile.read(length))
            if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(s, str) for s in pair):
                return self.reply(400)
            with inference:
                result = process(pair)
        except Exception:
            return self.reply(422)
        self.reply(200, result)


class Server(ThreadingHTTPServer):
    slots = threading.BoundedSemaphore(16)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(10)
        return sock, address

    def finish_request(self, sock, address):
        with self.context.wrap_socket(sock, server_side=True) as conn:
            super().finish_request(conn, address)

    def handle_error(self, request, client_address):
        pass  # no request or exception text in logs


def main():
    host = ipaddress.IPv4Address(os.getenv("QY_CENTER_BIND", "127.0.0.1"))
    nets = ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    if not any(host in ipaddress.ip_network(n) for n in nets):
        raise SystemExit("Set QY_CENTER_BIND to a private IPv4 address.")
    token = os.environ.pop("QY_CENTER_TOKEN", "")
    if not (32 <= len(token) <= 256 and token.isascii() and token.isprintable() and " " not in token):
        raise SystemExit("Set QY_CENTER_TOKEN to a random secret of at least 32 characters.")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(os.environ["QY_CENTER_CERT"], os.environ["QY_CENTER_KEY"])
    local_ner.pipeline()
    with Server((str(host), int(os.getenv("QY_CENTER_PORT", "18443"))), Handler) as server:
        server.authorization = ("Bearer " + token).encode("ascii")
        server.context = ctx
        print("TMX ready", server.server_address, flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
