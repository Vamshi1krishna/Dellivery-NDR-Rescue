"""Bounded, synchronous client for the Dellivery sandbox."""
import json
import os
import random
import re
import socket
import threading
import time
from collections import deque
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

DEFAULT_URL = 'https://d2fx6o52qv8n2b.cloudfront.net'
WRITE_KINDS = {'reattempt', 'address', 'payment-mode', 'rto', 'opt-out'}


class TMSError(RuntimeError):
    """Intentionally excludes response bodies, URLs, and credentials."""
    def __init__(self, status=None, *, retryable=False, code=None):
        self.status = status
        self.status_code = status
        self.retryable = retryable
        self.code = code
        super().__init__('TMS request failed' + (f' (HTTP {status})' if status else ''))


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class _Quota:
    def __init__(self):
        self._lock = threading.Lock()
        self._calls = deque()
        self._resume_at = 0.0

    def defer(self, seconds):
        with self._lock:
            self._resume_at = max(self._resume_at, time.monotonic() + seconds)

    def acquire(self):
        while True:
            with self._lock:
                now = time.monotonic()
                while self._calls and now - self._calls[0] >= 60:
                    self._calls.popleft()
                wait = self._resume_at - now
                if len(self._calls) >= 30:
                    wait = max(wait, self._calls[0] + 60 - now)
                if wait <= 0:
                    self._calls.append(now)
                    return
            time.sleep(wait)


class TMS:
    _quotas = {}
    _quota_lock = threading.Lock()

    def __init__(self, key, base=None):
        if not isinstance(key, str) or not key.strip() or any(c.isspace() for c in key):
            raise ValueError('A valid TMS key is required')
        self._key = key
        self.base = (base or os.getenv('TMS_BASE_URL') or DEFAULT_URL).rstrip('/')
        parsed = urlsplit(self.base)
        if (parsed.scheme not in {'http', 'https'} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.query or parsed.fragment
                or (parsed.scheme == 'http' and parsed.hostname not in {'127.0.0.1', '::1', 'localhost'})):
            raise ValueError('TMS base must use HTTPS, or HTTP on loopback for tests')
        with self._quota_lock:
            finger = sha256(key.encode()).digest()
            self._quota = self._quotas.setdefault(finger, _Quota())
        self._opener = build_opener(_NoRedirect())

    @staticmethod
    def _retry_after(value, fallback):
        if not value:
            return fallback
        try:
            return max(0, int(value))
        except ValueError:
            try:
                at = parsedate_to_datetime(value)
                if at.tzinfo is None:
                    at = at.replace(tzinfo=timezone.utc)
                return max(0, (at - datetime.now(timezone.utc)).total_seconds())
            except (TypeError, ValueError, OverflowError, AttributeError):
                return fallback

    def _request(self, path, *, body=None, idem=None):
        headers = {'Authorization': f'Bearer {self._key}', 'Accept': 'application/json'}
        data = None
        if body is not None:
            headers['Content-Type'] = 'application/json'
            data = json.dumps(body, ensure_ascii=False).encode()
        if idem is not None:
            headers['Idempotency-Key'] = idem
        request = Request(self.base + path, data=data, headers=headers)
        for i in range(5):
            self._quota.acquire()
            delay = min(0.35 * 2 ** i, 4.0) + random.uniform(0.0, 0.25)
            status = None
            try:
                with self._opener.open(request, timeout=8) as response:
                    raw = response.read()
                    result = json.loads(raw) if raw else {}
                    if not isinstance(result, dict):
                        raise ValueError('malformed TMS document')
                    return result
            except HTTPError as err:
                status = err.code
                if status == 429:
                    delay = self._retry_after(err.headers.get('Retry-After'), delay)
                    self._quota.defer(delay)
                elif not 500 <= status < 600 and status != 408:
                    err.close()
                    raise TMSError(status) from None
                err.close()
            except (URLError, TimeoutError, socket.timeout, HTTPException, OSError, ValueError):
                pass
            if i == 4 or (status == 429 and delay > 60):
                raise TMSError(status, retryable=True) from None
            if status != 429:
                time.sleep(delay)
        raise AssertionError('retry loop exhausted unexpectedly')

    @staticmethod
    def _items(result):
        for k in ('events', 'ndr_events', 'items', 'data', 'results'):
            records = result.get(k)
            if isinstance(records, list) and all(isinstance(r, dict) for r in records):
                return records
        raise TMSError(retryable=False, code='invalid_pagination_schema')

    def get_ndr(self, awb):
        # Closed events must still be addressable when inspecting an earlier outcome.
        for status in ('open', 'closed'):
            try:
                data = self._request('/v1/ndr?' + urlencode({'awb': awb, 'status': status}))
            except TMSError as exc:
                if exc.status == 404:
                    continue
                raise
            if data.get('awb') == awb:
                return data
            for row in self._items(data):
                if row.get('awb') == awb:
                    return row
        return None

    def ndr_feed(self, status='open', per_page=50):
        if status not in {'open', 'closed'} or not 1 <= per_page <= 50:
            raise ValueError('Invalid TMS feed options')
        page = 1
        while True:
            query = urlencode({'status': status, 'page': page, 'per_page': per_page})
            result = self._request('/v1/ndr?' + query)
            yield from self._items(result)
            after = result.get('next_page')
            if after is None:
                return
            if isinstance(after, str) and after.isdecimal():
                after = int(after)
            if type(after) is not int or after <= page:
                raise TMSError(retryable=False, code='invalid_next_page')
            page = after

    @staticmethod
    def _awb_segment(awb):
        if not isinstance(awb, str) or not awb or awb in {'.', '..'}:
            raise ValueError('Invalid shipment reference')
        return quote(awb, safe='')

    def shipment(self, awb):
        return self._request('/v1/shipments/' + self._awb_segment(awb))

    def valid_pin(self, pin):
        if not isinstance(pin, str) or not re.fullmatch(r'[1-9][0-9]{5}', pin):
            return False
        try:
            data = self._request('/v1/pincodes/' + quote(pin, safe=''))
        except TMSError as exc:
            if exc.status == 404:
                return False
            raise
        for k in ('serviceable', 'valid', 'is_serviceable'):
            if isinstance(data.get(k), bool):
                return data[k]
        raise TMSError(retryable=False, code='invalid_pincode_schema')

    def write(self, awb, kind, payload, idempotency_key):
        if kind not in WRITE_KINDS or not isinstance(payload, dict):
            raise ValueError('Invalid TMS write')
        if not isinstance(idempotency_key, str) or not re.fullmatch(r'[!-~]{1,128}', idempotency_key):
            raise ValueError('TMS write requires a stable Idempotency-Key')
        return self._request('/v1/shipments/' + self._awb_segment(awb) + '/' + kind,
                             body=payload, idem=idempotency_key)
