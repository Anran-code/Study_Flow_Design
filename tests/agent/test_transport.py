import time
import pytest
import httpx
from backend.app.agent.preferences import bounded_call


def test_total_timeout_stops_waiting_for_late_transport():
    def slow(*args):
        time.sleep(.2)
        return {'preference':'KEEP_CURRENT'}
    began=time.monotonic()
    with pytest.raises(httpx.ReadTimeout):bounded_call(slow,{},'intent',.02)
    assert time.monotonic()-began<.15
