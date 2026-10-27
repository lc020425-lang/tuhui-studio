"""离线攻击回归：不连接模型服务，不读取真实凭据。"""
import io
import json
from pathlib import Path
import socket
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request

import image_to_image_dual_988665 as engine


PUBLIC = (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443))
PRIVATE = (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("169.254.169.254", 443))


class Response(io.BytesIO):
    def __init__(self, status=200, data=b"image"):
        super().__init__(data)
        self.status = status

    def getheader(self, name):
        return "image/png" if name == "Content-Type" else None


class URLBoundaryTests(unittest.TestCase):
    def test_post_rejects_non_http_and_ambiguous_urls_before_transport(self):
        urls = (
            "file:///private/key", "ftp://images.test/value", "https://user:key@images.test/v1",
            "https://images.test\\@127.0.0.1/v1", "https://images.test:0/v1",
            "https://images.test:99999/v1", "https://images.test/v1\n", "https://images.test/v1#fragment",
        )
        with patch.object(engine, "_select_transport") as transport:
            for url in urls:
                with self.subTest(url=url), self.assertRaises(engine.GatewayError) as raised:
                    engine._post_bytes(url, b"{}", "application/json", "fixture-key", 2, 0, "auto")
                self.assertEqual(raised.exception.error_type, "invalid_base_url")
        transport.assert_not_called()

    def test_base_url_validation_runs_before_nana_can_strip_userinfo(self):
        for url in ("file:///tmp", "https://user:key@images.test/v1", "https://images.test/v1?key=value"):
            with self.subTest(url=url), self.assertRaises(engine.GatewayError):
                engine._nana_endpoint(url, "nana-banana-2")
        self.assertEqual(engine._nana_endpoint("https://[::1]:8443/v1", "nana-banana-2"),
                         "https://[::1]:8443/v1beta/models/nana-banana-2:generateContent")

    def test_urllib_redirect_handler_never_constructs_a_followup_request(self):
        handler = engine._NoRedirect()
        request = urllib.request.Request("https://gateway.test/image", headers={"Authorization": "Bearer fixture-key"})
        for destination in ("https://attacker.test/key", "http://gateway.test/image", "file:///private/key"):
            with self.subTest(destination=destination), self.assertRaises(engine.GatewayError) as raised:
                handler.redirect_request(request, None, 302, "Found", {}, destination)
            self.assertEqual(raised.exception.error_type, "unsafe_redirect")

    def test_urllib_http_error_redirect_is_not_retried(self):
        opener = Mock()
        opener.open.side_effect = urllib.error.HTTPError("https://gateway.test/image", 307, "redirect", {}, io.BytesIO())
        with patch.object(engine, "_select_transport", return_value="urllib"), patch.object(engine.urllib.request, "build_opener", return_value=opener):
            with self.assertRaises(engine.GatewayError) as raised:
                engine._post_bytes("https://gateway.test/image", b"sensitive-body", "application/json", "fixture-key", 2, 4, "urllib")
        self.assertEqual(raised.exception.error_type, "unsafe_redirect")
        self.assertEqual(opener.open.call_count, 1)

    def test_requests_post_disables_redirects_and_rejects_307(self):
        session = Mock()
        session.post.return_value = SimpleNamespace(content=b"{}", status_code=307, headers={"location": "https://attacker.test"})
        with patch.object(engine, "_select_transport", return_value="requests"), patch.object(engine, "_requests_session", return_value=session):
            with self.assertRaises(engine.GatewayError) as raised:
                engine._post_bytes("https://gateway.test/image", b"sensitive-body", "application/json", "fixture-key", 2, 0, "requests")
        self.assertEqual(raised.exception.error_type, "unsafe_redirect")
        self.assertIs(session.post.call_args.kwargs["allow_redirects"], False)

    def test_httpx_client_disables_redirects_and_post_rejects_302(self):
        library = SimpleNamespace(Client=Mock(), Limits=Mock(), Timeout=Mock())
        engine._close_clients()
        with patch.object(engine, "httpx", library):
            engine._httpx_client()
            self.assertIs(library.Client.call_args.kwargs["follow_redirects"], False)
        engine._close_clients()
        client = Mock()
        client.post.return_value = SimpleNamespace(content=b"{}", status_code=302, headers={}, http_version="HTTP/2")
        with patch.object(engine, "httpx", library), patch.object(engine, "_select_transport", return_value="httpx"), patch.object(engine, "_httpx_client", return_value=client):
            with self.assertRaises(engine.GatewayError) as raised:
                engine._post_bytes("https://gateway.test/image", b"sensitive-body", "application/json", "fixture-key", 2, 0, "httpx")
        self.assertEqual(raised.exception.error_type, "unsafe_redirect")

    def test_public_cdn_download_does_not_receive_gateway_credentials(self):
        connection = Mock()
        connection.getresponse.return_value = Response()
        with patch.object(engine.socket, "getaddrinfo", return_value=[PUBLIC]), patch.object(engine, "_download_connection", return_value=connection):
            self.assertEqual(engine._download("https://cdn.test/a.png?sig=fixture", "fixture-key", 2, "auto", "https://gateway.test/v1"), (b"image", "image/png"))
        self.assertEqual(connection.request.call_args.args, ("GET", "/a.png?sig=fixture"))
        self.assertNotIn("Authorization", connection.request.call_args.kwargs["headers"])
        connection.close.assert_called_once()

    def test_credentials_require_matching_scheme_host_and_effective_port(self):
        for url, expected in (("https://gateway.test/a.png", True), ("https://GATEWAY.test:443/a.png", True), ("https://gateway.test:8443/a.png", False)):
            with self.subTest(url=url):
                connection = Mock()
                connection.getresponse.return_value = Response()
                with patch.object(engine.socket, "getaddrinfo", return_value=[PUBLIC]), patch.object(engine, "_download_connection", return_value=connection):
                    engine._download(url, "fixture-key", 2, "auto", "https://gateway.test/v1")
                self.assertEqual(connection.request.call_args.kwargs["headers"].get("Authorization"), "Bearer fixture-key" if expected else None)

    def test_http_downgrade_or_external_plain_http_is_rejected_before_dns(self):
        with patch.object(engine.socket, "getaddrinfo") as resolve:
            for url in ("http://gateway.test/image", "http://cdn.test/image", "https://user:key@cdn.test/image", "file:///private/key"):
                with self.subTest(url=url), self.assertRaises(engine.GatewayError):
                    engine._download(url, "fixture-key", 2, "auto", "https://gateway.test/v1")
        resolve.assert_not_called()

    def test_untrusted_private_or_mixed_dns_answers_are_blocked(self):
        answers = [PRIVATE, (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("127.0.0.1", 443)),
                   (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("10.0.0.1", 443)),
                   (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("::1", 443, 0, 0)),
                   (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("::ffff:169.254.169.254", 443, 0, 0)),
                   (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("224.0.0.1", 443)),
                   (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("fec0::1", 443, 0, 0))]
        with patch.object(engine, "_download_connection") as connection:
            for answer in answers:
                for values in ([answer], [PUBLIC, answer]):
                    with self.subTest(values=values), patch.object(engine.socket, "getaddrinfo", return_value=values):
                        with self.assertRaises(engine.GatewayError) as raised:
                            engine._download("https://cdn.test/image", "fixture-key", 2, "auto", "https://gateway.test/v1")
                        self.assertEqual(raised.exception.error_type, "unsafe_image_url")
        connection.assert_not_called()

    def test_explicit_private_model_origin_remains_supported(self):
        connection = Mock()
        connection.getresponse.return_value = Response()
        with patch.object(engine.socket, "getaddrinfo", return_value=[PRIVATE]), patch.object(engine, "_download_connection", return_value=connection):
            engine._download("http://private-model.test:8080/image", "fixture-key", 2, "auto", "http://private-model.test:8080/v1")
        self.assertEqual(connection.request.call_args.kwargs["headers"]["Authorization"], "Bearer fixture-key")

    def test_download_rejects_redirect_without_reading_body_or_following_location(self):
        response = Response(302)
        connection = Mock()
        connection.getresponse.return_value = response
        with patch.object(engine.socket, "getaddrinfo", return_value=[PUBLIC]) as resolve, patch.object(engine, "_download_connection", return_value=connection):
            with self.assertRaises(engine.GatewayError) as raised:
                engine._download("https://cdn.test/image", "fixture-key", 2, "auto", "https://gateway.test/v1")
        self.assertEqual(raised.exception.error_type, "unsafe_redirect")
        self.assertEqual(resolve.call_count, 1)
        connection.request.assert_called_once()
        connection.close.assert_called_once()

    def test_connection_uses_verified_address_without_second_dns_lookup(self):
        parsed = engine._http_url("https://cdn.test/a.png", "invalid_image_url")
        stream = Mock()
        with patch.object(engine.socket, "socket", return_value=stream), patch.object(engine.socket, "getaddrinfo", side_effect=AssertionError("不得二次解析")):
            connection = engine._download_connection(parsed, [PUBLIC], 3)
            self.assertEqual(connection.host, "cdn.test")
            actual = connection._create_connection(("cdn.test", 443), timeout=3)
        self.assertIs(actual, stream)
        stream.connect.assert_called_once_with(("93.184.216.34", 443))
        stream.settimeout.assert_called_once_with(3)

    def test_https_connect_keeps_tls_hostname_and_host_header_while_pinning_address(self):
        parsed = engine._http_url("https://cdn.test/a.png", "invalid_image_url")
        stream, context, tls = Mock(), Mock(check_hostname=True, verify_mode=engine.ssl.CERT_REQUIRED), Mock()
        context.wrap_socket.return_value = tls
        with patch.object(engine.socket, "socket", return_value=stream), patch.object(engine.socket, "getaddrinfo", side_effect=AssertionError("不得二次解析")), patch.object(engine.ssl, "_create_default_https_context", return_value=context):
            connection = engine._download_connection(parsed, [PUBLIC], 3)
            connection.request("GET", "/a.png")
        stream.connect.assert_called_once_with(("93.184.216.34", 443))
        context.wrap_socket.assert_called_once_with(stream, server_hostname="cdn.test")
        self.assertIn(b"Host: cdn.test\r\n", tls.sendall.call_args.args[0])

    def test_download_limit_is_enforced(self):
        response = Response()
        response.read = Mock(return_value=b"x" * (64 * 1024 * 1024 + 1))
        connection = Mock()
        connection.getresponse.return_value = response
        with patch.object(engine.socket, "getaddrinfo", return_value=[PUBLIC]), patch.object(engine, "_download_connection", return_value=connection):
            with self.assertRaises(engine.GatewayError) as raised:
                engine._download("https://cdn.test/image", "fixture-key", 2, "auto", "https://gateway.test/v1")
        self.assertEqual(raised.exception.error_type, "image_download_too_large")
        response.read.assert_called_once_with(64 * 1024 * 1024 + 1)


class ProcessBoundaryTests(unittest.TestCase):
    def test_business_payload_never_becomes_code_or_process_options(self):
        payload = {"prompt": "$(touch injected); & --help", "model": "-c malicious", "save_dir": "unused"}
        observed = {}

        def popen(args, **kwargs):
            observed.update(args=args, kwargs=kwargs, payload=json.loads(Path(args[args.index("--input-json") + 1]).read_text("utf-8")))
            Path(args[args.index("--result-json") + 1]).write_text(json.dumps({"success": False}), encoding="utf-8")
            return SimpleNamespace(communicate=lambda: (b"", b""), returncode=0)

        with patch.object(engine, "_child_interpreter_candidates", return_value=[str(Path(__import__("sys").executable).resolve())]), patch.object(engine.subprocess, "Popen", side_effect=popen):
            result = json.loads(engine._launch_child(payload))
        self.assertEqual(observed["payload"], payload)
        self.assertEqual(observed["args"][1:3], ["-c", engine._CHILD_BOOTSTRAP])
        self.assertFalse(observed["kwargs"].get("shell", False))
        self.assertNotIn(payload["prompt"], observed["args"])
        self.assertNotIn(payload["model"], observed["args"])
        self.assertEqual(result["isolation_result_source"], "result_file")
        self.assertFalse(Path(observed["args"][observed["args"].index("--input-json") + 1]).exists())

    def test_actual_isolated_child_accepts_only_json_without_network(self):
        result = json.loads(engine.main({"prompt": "$(touch injected); --help"}))
        self.assertFalse(result["success"])
        self.assertEqual(result["error_type"], "missing_save_dir")
        self.assertTrue(result["process_isolated"])
        self.assertEqual(result["isolation_result_source"], "result_file")


if __name__ == "__main__":
    unittest.main()
