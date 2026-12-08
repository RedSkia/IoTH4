// Codec/payload formatter. Samme fil virker begge steder:
// - ChirpStack: device profile -> Codec -> JavaScript functions (cs_setup.py lægger den ind).
// - TTN: enheden -> Payload formatters -> Uplink/Downlink -> Custom JavaScript formatter.
// (Linjen nederst gør filen testbar i Node, netværksserveren ignorerer den.)

// Uplink port 1: temperatur som int16 x 100, big-endian. 09 2E -> 23.5, FE 0C -> -5
function decodeUplink(input) {
  if (input.fPort !== 1) {
    return { errors: ['ukendt port ' + input.fPort] };
  }
  if (input.bytes.length !== 2) {
    return { errors: ['forventer 2 bytes, fik ' + input.bytes.length] };
  }
  var raw = (input.bytes[0] << 8) | input.bytes[1];   // 0..65535
  if (raw & 0x8000) raw -= 0x10000;                   // fortegn: int16
  var warnings = [];
  if (raw === -12700) warnings.push('sensoren er ikke fundet (-127 °C): tjek ledninger og pull-up');
  if (raw === 8500) warnings.push('85 °C: sensoren nåede ikke at måle');
  return { data: { temperature: raw / 100 }, warnings: warnings };
}

// Downlinks, så de kan sendes som JSON i TTN-konsollen:
//   port 1: { "alarm": true }      -> 01
//   port 2: { "interval": 300 }    -> 01 2C (sekunder, big-endian)
function encodeDownlink(input) {
  var d = input.data;
  if (typeof d.alarm === 'boolean') {
    return { fPort: 1, bytes: [d.alarm ? 1 : 0] };
  }
  if (typeof d.interval === 'number' && d.interval % 1 === 0 && d.interval >= 10 && d.interval <= 65535) {
    return { fPort: 2, bytes: [(d.interval >> 8) & 0xff, d.interval & 0xff] };
  }
  return { errors: ['forventer { "alarm": true/false } eller { "interval": 10..65535 }'] };
}

function decodeDownlink(input) {
  if (input.fPort === 1 && input.bytes.length === 1 && input.bytes[0] <= 1) {
    return { data: { alarm: input.bytes[0] === 1 } };
  }
  if (input.fPort === 2 && input.bytes.length === 2) {
    return { data: { interval: (input.bytes[0] << 8) | input.bytes[1] } };
  }
  return { errors: ['ukendt downlink'] };
}

if (typeof module !== 'undefined') module.exports = { decodeUplink: decodeUplink, encodeDownlink: encodeDownlink, decodeDownlink: decodeDownlink };
