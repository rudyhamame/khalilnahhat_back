const PATHS=['photos','files'];
function removedBookingFiles(before,after){
 const retained=new Set(PATHS.flatMap(key=>(after?.references?.[key]||[]).map(item=>item.url)));
 return PATHS.flatMap(key=>before?.references?.[key]||[]).filter(item=>item?.url&&!retained.has(item.url));
}
// A permanently removed upload must not stay owned by an undo snapshot.
function stripRemovedFiles(value,urls){
 if(Array.isArray(value))return value.filter(item=>!urls.has(typeof item==='string'?item:item?.url)).map(item=>stripRemovedFiles(item,urls));
 if(value&&typeof value==='object'&&!(value instanceof Date)&&!value._bsontype)return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,stripRemovedFiles(item,urls)]));
 return value;
}
module.exports={removedBookingFiles,stripRemovedFiles};
