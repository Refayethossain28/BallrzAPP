const {chromium}=require('playwright'),fs=require('fs'),http=require('http'),path=require('path');
const [,,ad,mode,a,b,to]=process.argv;(async()=>{
const srv=http.createServer((q,r)=>{const f=path.join(__dirname,'p',decodeURIComponent(q.url.split('?')[0]).replace(/\/$/,'/index.html'));fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);return r.end()}const x={'.html':'text/html','.css':'text/css','.webp':'image/webp','.jpg':'image/jpeg','.ttf':'font/ttf'}[path.extname(f)];r.writeHead(200,{'content-type':x||''});r.end(d)})}).listen(0);
const br=await chromium.launch(),pg=await br.newPage({viewport:{width:1080,height:1920}});pg.on('pageerror',e=>console.log('ERR',e.message));
await pg.goto(`http://localhost:${srv.address().port}/?ad=${ad}`);await pg.waitForFunction('window.READY',null,{timeout:60000});
const D=await pg.evaluate('DUR'),N=Math.round(D*30);fs.mkdirSync(`f_${ad}`,{recursive:true});fs.mkdirSync('t',{recursive:true});
if(mode=='test'){for(const t of a.split(',')){await pg.evaluate(t=>seek(t),+t);await pg.screenshot({path:`t/${ad}_${String(+t*100|0).padStart(5,'0')}.jpg`,type:'jpeg',quality:85})}}
else{for(let i=+a;i<(+to||N);i+=+b){await pg.evaluate(t=>seek(t),i/30);await pg.screenshot({path:`f_${ad}/${String(i).padStart(4,'0')}.jpg`,type:'jpeg',quality:96})}}
await br.close();srv.close()})();
