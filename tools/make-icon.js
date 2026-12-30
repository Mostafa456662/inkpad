// Draws build/icon.png. Run: npx electron tools/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('about:blank');
  const geo = fs.readFileSync(path.join(__dirname, '../src/geometry.js'), 'utf8');
  const url = await w.webContents.executeJavaScript(`(()=>{${geo}
    const c=document.createElement('canvas');c.width=c.height=1024;const x=c.getContext('2d');
    x.fillStyle='#1c1f24';x.beginPath();x.roundRect(100,100,824,824,186);x.fill();x.save();x.clip();
    x.strokeStyle='#2f343c';x.lineWidth=5;for(let i=100;i<930;i+=103){x.beginPath();x.moveTo(i,100);x.lineTo(i,924);x.moveTo(100,i);x.lineTo(924,i);x.stroke()}x.restore();
    x.fillStyle='rgb(255 224 61 / .85)';x.beginPath();x.roundRect(232,590,560,128,64);x.fill();
    const p=[];for(let i=0;i<=40;i++){const t=i/40;p.push(250+t*520,520+Math.sin(t*9.2)*150*(1-t*.35),.25+.75*Math.abs(Math.sin(t*4.4+.5)))}
    const q=new Path2D();Geo.ribbon(q,Geo.dense(p),74);x.fillStyle='#f1f2f4';x.fill(q);return c.toDataURL()})()`);
  fs.writeFileSync(path.join(__dirname, '../build/icon.png'), Buffer.from(url.split(',')[1], 'base64'));
  app.quit();
});
