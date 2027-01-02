# The Jaeger client still works with the updated thrift: one trace, written and read back.
import jaeger_client.reporter  # noqa: F401
import opentracing  # noqa: F401
import thrift
from jaeger_client.thrift_gen.jaeger import ttypes as j
from thrift.protocol import TBinaryProtocol, TCompactProtocol
from thrift.transport.TTransport import TMemoryBuffer

span = j.Span(traceIdLow=1, traceIdHigh=2, spanId=3, parentSpanId=0, operationName="op", flags=1,
              startTime=5, duration=6, tags=[j.Tag(key="k", vType=j.TagType.STRING, vStr="v")])
batch = j.Batch(process=j.Process(serviceName="s"), spans=[span])
for proto in (TBinaryProtocol.TBinaryProtocol, TCompactProtocol.TCompactProtocol):
    out = TMemoryBuffer()
    batch.write(proto(out))
    back = j.Batch()
    back.read(proto(TMemoryBuffer(out.getvalue())))
    assert back == batch, proto
print("thrift: trace written and read back")
