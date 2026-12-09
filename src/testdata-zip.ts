import { inflateRawSync } from 'node:zlib';

export const maxTestdataZipBytes = 48 * 1024 * 1024;
const maxPointBytes = 1024 * 1024;
const points = Array.from({length:20}, (_,i) => String(i+1).padStart(2,'0'));
const expectedNames = ['config.yaml', ...points.flatMap(n => [n+'.in',n+'.out'])];
const expected = new Set(expectedNames);
const manifest = Buffer.from('cases:\n'+points.map(n=>'  - input: '+n+'.in\n    output: '+n+'.out\n').join(''));
const maxExpandedBytes = points.length * 2 * maxPointBytes + manifest.length;

export type TestdataZipFile = { readonly name:string; readonly bytes:Buffer };

export class InvalidTestdataZip extends Error {
  constructor() { super('invalid_testdata_zip'); this.name = 'InvalidTestdataZip'; }
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new InvalidTestdataZip();
}

const table = Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++) n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});

function crc32(bytes:Uint8Array) {
  let crc=0xffffffff;
  for (const byte of bytes) crc=(crc>>>8)^table[(crc^byte)&0xff]!;
  return (crc^0xffffffff)>>>0;
}

type Header = {
  name:string; nameLength:number; method:number; needed:number; dosTime:number; dosDate:number;
  crc:number; packed:number; unpacked:number; offset:number;
};

function regularFile(creator:number, attrs:number) {
  const system=creator>>>8;
  const low=attrs&0xffff;
  if (low!==0 && low!==0x20) return false; // no DOS directory, volume, reparse or reserved flags
  const mode=attrs>>>16;
  if (system===0) return mode===0;
  // CPython ZipFile.writestr emits Unix owner permissions but no type bits.
  // Also accept explicitly regular mode; reject every non-regular type.
  return system===3 && ([0,0o100000].includes(mode & ~0o777));
}

function expand(method:number, packed:Buffer, length:number) {
  if(method===0) {
    requireValid(packed.length===length);
    return Buffer.from(packed);
  }
  // Node's typings do not overload info:true, which returns the engine and its
  // exact consumed input count. That check rejects concatenated/raw trailing data.
  const {buffer,engine}=inflateRawSync(packed,{info:true,maxOutputLength:Math.max(1,length)}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
  requireValid(engine.bytesWritten===packed.length && buffer.length===length);
  return buffer;
}

// Reads all files into bounded process memory before the caller can write any of
// them. Only the canonical 20-pair TaskVM manifest is accepted, never parsed as
// general YAML. No filesystem extraction or caller-controlled path occurs here.
export function parseTestdataZip(input:Uint8Array): readonly TestdataZipFile[] {
  try {
    requireValid(input instanceof Uint8Array && input.byteLength>=22 && input.byteLength<=maxTestdataZipBytes);
    const data=Buffer.from(input.buffer,input.byteOffset,input.byteLength);
    const end=data.length-22;
    requireValid(data.readUInt32LE(end)===0x06054b50 && data.readUInt16LE(end+4)===0
      && data.readUInt16LE(end+6)===0 && data.readUInt16LE(end+8)===expectedNames.length
      && data.readUInt16LE(end+10)===expectedNames.length && data.readUInt16LE(end+20)===0);
    const centralSize=data.readUInt32LE(end+12), centralStart=data.readUInt32LE(end+16);
    requireValid(centralStart>0 && centralSize>0 && centralStart+centralSize===end);

    const entries:Header[]=[];
    const names=new Set<string>();
    let pos=centralStart, expanded=0;
    for(let i=0;i<expectedNames.length;i++) {
      requireValid(pos+46<=end && data.readUInt32LE(pos)===0x02014b50);
      const creator=data.readUInt16LE(pos+4), needed=data.readUInt16LE(pos+6);
      const method=data.readUInt16LE(pos+10), nameLength=data.readUInt16LE(pos+28);
      const next=pos+46+nameLength;
      requireValid((needed===10||needed===20) && data.readUInt16LE(pos+8)===0 && (method===0||method===8)
        && nameLength>=5 && nameLength<=11 && next<=end
        && data.readUInt16LE(pos+30)===0 && data.readUInt16LE(pos+32)===0 && data.readUInt16LE(pos+34)===0
        && data.readUInt16LE(pos+36)===0 && regularFile(creator,data.readUInt32LE(pos+38)));
      const name=data.toString('latin1',pos+46,next);
      requireValid(expected.has(name) && !names.has(name));
      names.add(name);
      const unpacked=data.readUInt32LE(pos+24), packed=data.readUInt32LE(pos+20);
      requireValid((name==='config.yaml' ? unpacked===manifest.length : unpacked<=maxPointBytes)
        && (!name.endsWith('.in') || unpacked>0) && packed<=centralStart
        && (method===0 ? packed===unpacked : packed>0));
      expanded+=unpacked;
      requireValid(expanded<=maxExpandedBytes);
      entries.push({name,nameLength,method,needed,dosTime:data.readUInt16LE(pos+12),dosDate:data.readUInt16LE(pos+14),
        crc:data.readUInt32LE(pos+16),packed,unpacked,offset:data.readUInt32LE(pos+42)});
      pos=next;
    }
    requireValid(pos===end);

    // A bijection between central records and contiguous local records rejects
    // aliases, overlaps, gaps, preambles, data descriptors and trailing bytes.
    entries.sort((a,b)=>a.offset-b.offset);
    pos=0;
    const contents=new Map<string,TestdataZipFile>();
    for(const file of entries) {
      const start=pos+30+file.nameLength, stop=start+file.packed;
      requireValid(file.offset===pos && stop<=centralStart && data.readUInt32LE(pos)===0x04034b50
        && data.readUInt16LE(pos+4)===file.needed && data.readUInt16LE(pos+6)===0
        && data.readUInt16LE(pos+8)===file.method && data.readUInt16LE(pos+10)===file.dosTime
        && data.readUInt16LE(pos+12)===file.dosDate && data.readUInt32LE(pos+14)===file.crc
        && data.readUInt32LE(pos+18)===file.packed && data.readUInt32LE(pos+22)===file.unpacked
        && data.readUInt16LE(pos+26)===file.nameLength && data.readUInt16LE(pos+28)===0
        && data.toString('latin1',pos+30,start)===file.name);
      const bytes=expand(file.method,data.subarray(start,stop),file.unpacked);
      requireValid(crc32(bytes)===file.crc && (file.name!=='config.yaml'||bytes.equals(manifest)));
      contents.set(file.name,Object.freeze({name:file.name,bytes}));
      pos=stop;
    }
    requireValid(pos===centralStart);
    return Object.freeze(expectedNames.map(name=>contents.get(name)!));
  } catch (error) {
    if (error instanceof InvalidTestdataZip) throw error;
    throw new InvalidTestdataZip();
  }
}
