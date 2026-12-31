/** Archives for the folder tests, built in memory. Synthetic bytes only. */
import { crc32 } from "node:zlib";

/**
 * A ZIP with one stored member. The default member is the one Health Connect
 * writes; any other name makes it somebody else's archive. `padding` puts
 * that many bytes in front of the archive's directory; `method` and `inflated`
 * forge what the directory says about the member.
 */
export function fakeZip(
  tag: string,
  {
    member = "health_connect_export.db",
    padding = 0,
    method = 0,
    inflated = undefined as number | undefined,
  } = {},
): Buffer {
  const name = Buffer.from(member);
  const data = Buffer.concat([Buffer.from(tag), Buffer.alloc(padding, 7)]);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(inflated ?? data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}
