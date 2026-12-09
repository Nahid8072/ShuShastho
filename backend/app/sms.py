"""Text messages (OTP codes) through the BulkSMSBD gateway.

Environment (backend/.env and the Vercel project):
  BULKSMSBD_API_KEY    API key from the BulkSMSBD dashboard (required to send)
  BULKSMSBD_SENDER_ID  approved sender id / masking name (required to send)
  BULKSMSBD_URL        optional, default http://bulksmsbd.net/api/smsapi

Without the key and sender id nothing is sent and `send_sms` raises SmsError, so a sign-up never silently
"succeeds" without a code. Phone numbers are the canonical 11-digit form (01XXXXXXXXX); the gateway gets 8801XXXXXXXXX.
"""
import json
import logging
import os
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger("shushastho.sms")

DEFAULT_URL = "http://bulksmsbd.net/api/smsapi"
# BulkSMSBD answers {"response_code": 202, "success_message": "SMS Submitted Successfully", ...} on success.
SUCCESS_CODE = 202
TIMEOUT_SECONDS = 10


class SmsError(Exception):
    """The SMS could not be sent (not configured, network error, or the gateway refused it)."""


def is_configured() -> bool:
    return bool(os.getenv("BULKSMSBD_API_KEY") and os.getenv("BULKSMSBD_SENDER_ID"))


def send_sms(phone: str, message: str) -> None:
    """Send one text message. Raises SmsError on any failure."""
    api_key, sender = os.getenv("BULKSMSBD_API_KEY"), os.getenv("BULKSMSBD_SENDER_ID")
    if not api_key or not sender:
        raise SmsError("SMS is not configured (BULKSMSBD_API_KEY / BULKSMSBD_SENDER_ID)")
    query = urllib.parse.urlencode({
        "api_key": api_key, "type": "text", "number": "88" + phone, "senderid": sender, "message": message,
    })
    url = f"{os.getenv('BULKSMSBD_URL', DEFAULT_URL)}?{query}"
    try:
        with urllib.request.urlopen(url, timeout=TIMEOUT_SECONDS) as response:
            body = response.read().decode("utf-8", "replace")
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        log.warning("SMS gateway unreachable: %s", type(error).__name__)
        raise SmsError("SMS gateway unreachable") from error
    try:
        code = int(json.loads(body).get("response_code"))
    except (ValueError, TypeError, AttributeError):
        code = None
    if code != SUCCESS_CODE:
        # Never log the message itself: it contains the code.
        log.warning("SMS gateway refused the message (response_code=%s)", code)
        raise SmsError(f"SMS gateway refused the message ({code})")
