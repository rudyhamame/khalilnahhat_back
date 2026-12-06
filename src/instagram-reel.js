function instagramReelUrl(value){
 try{const url=new URL(value),match=url.pathname.match(/^\/reel\/([A-Za-z0-9_-]+)\/?$/);
  if(url.protocol!=='https:'||!['instagram.com','www.instagram.com','m.instagram.com'].includes(url.hostname)||url.username||url.password||url.port||!match)return null;
  return `https://www.instagram.com/reel/${match[1]}/`;
 }catch{return null;}
}
module.exports={instagramReelUrl};
