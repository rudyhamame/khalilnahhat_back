// Call only after the enclosing draft/booking has passed its owner/admin access check.
function authorizeBookingFiles(value){
 const media=require('./vps-media');
 if(!media.enabled())return value;
 return media.store().rewrite(value,{authorizePrivate:true});
}
function ownsBookingFiles(order,user){
 const media=require('./vps-media');if(!media.enabled()||user?.isAdmin)return true;
 const owner=String(user?._id||user?.id||'');
 return ['photos','files'].every(key=>(order?.references?.[key]||[]).every(file=>{const m=media.store().metadata(file.url);return !m||m.delivery==='upload'||m.owners?.includes(owner);}));
}
module.exports={authorizeBookingFiles,ownsBookingFiles};
