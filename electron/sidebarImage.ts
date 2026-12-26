// Only fixed raster formats; reject animated images and oversized dimensions before IPC.
export function rasterInfo(b:Buffer,name:string):{mime:string;width:number;height:number}|null{
  let width=0,height=0,mime='';
  try{
    if(/\.png$/i.test(name)&&b.length>=33&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&b.readUInt32BE(8)===13&&b.toString('ascii',12,16)==='IHDR'){
      mime='image/png';width=b.readUInt32BE(16);height=b.readUInt32BE(20);
      let ended=false;for(let i=8;i+12<=b.length;){const n=b.readUInt32BE(i),tag=b.toString('ascii',i+4,i+8);if(tag==='acTL'||tag==='fcTL'||tag==='fdAT'||tag==='IHDR'&&i!==8||n>b.length-i-12)return null;i+=n+12;if(tag==='IEND'){ended=n===0&&i===b.length;break;}}if(!ended)return null;
    }else if(/\.jpe?g$/i.test(name)&&b[0]===255&&b[1]===216){
      mime='image/jpeg';let i=2;
      while(i+4<b.length){if(b[i++]!==255)return null;while(b[i]===255)i++;const tag=b[i++];if(tag===0xda||tag===0xd9)break;const n=b.readUInt16BE(i);if(n<2||i+n>b.length)return null;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(tag)){if(n<8)return null;height=b.readUInt16BE(i+3);width=b.readUInt16BE(i+5);break;}i+=n;}
    }else if(/\.webp$/i.test(name)&&b.length>=26&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'&&b.readUInt32LE(4)+8===b.length){
      mime='image/webp';let canvasW=0,canvasH=0,frames=0,i=12;
      for(;i+8<=b.length;){const tag=b.toString('ascii',i,i+4),n=b.readUInt32LE(i+4),q=i+8;
        if(n>b.length-q)return null;
        if(tag==='ANIM'||tag==='ANMF')return null;
        if(tag==='VP8X'){if(i!==12||n!==10||b[q]&2)return null;canvasW=b.readUIntLE(q+4,3)+1;canvasH=b.readUIntLE(q+7,3)+1;}
        else if(tag==='VP8L'){if(n<5||b[q]!==0x2f||++frames!==1)return null;const v=b.readUInt32LE(q+1);width=(v&0x3fff)+1;height=((v>>>14)&0x3fff)+1;}
        else if(tag==='VP8 '){if(n<10||b[q+3]!==0x9d||b[q+4]!==1||b[q+5]!==0x2a||++frames!==1)return null;width=b.readUInt16LE(q+6)&0x3fff;height=b.readUInt16LE(q+8)&0x3fff;}
        i=q+n+(n&1);
      }if(i!==b.length||frames!==1||canvasW&&(width!==canvasW||height!==canvasH))return null;
    }
  }catch{return null;}
  return mime&&width>0&&height>0&&width<=8192&&height<=8192&&width*height<=16000000?{mime,width,height}:null;
}
