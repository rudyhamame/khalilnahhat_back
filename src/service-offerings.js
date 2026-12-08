// Catalogue offerings are saleable services; equipment categories are not.
const coreIds=new Set(['dj','mc','rental']);
const isServiceOffering=row=>row?.kind==='service'&&(coreIds.has(row.id)||row.serviceType==='offering');
const selectedServiceIds=order=>[...new Set([...(order?.services||[]).filter(id=>coreIds.has(id)),...require('./eventOrderCore.mjs').selectedServiceOfferings(order)])];
function serviceQuoteLines(order,catalog=[]){
 return selectedServiceIds(order).map(id=>({serviceId:`svc-${id}`,name:id==='rental'?'Equipment Rental':catalog.find(row=>isServiceOffering(row)&&row.id===id)?.name||order.music?.serviceChoices?.[id]?.name||({dj:'DJ service',mc:'MC hosting'})[id]||id.replaceAll('-',' '),category:'service',quantity:1}));
}
function reconcileServiceLines(items,order,catalog=[]){
 const saved=new Map((items||[]).map(item=>[item.serviceId,item]));
 return [...serviceQuoteLines(order,catalog).map(item=>({...item,unitPrice:saved.get(item.serviceId)?.unitPrice??null})),...(items||[]).filter(item=>!item.serviceId.startsWith('svc-'))];
}
function pricingServiceOfferings(catalog){return catalog.filter(isServiceOffering).map(service=>({id:`svc-${service.id}`,name:service.id==='rental'?'Equipment Rental':service.name,type:'service',category:service.category||'service',isActive:service.isActive!==false,stock:['dj','mc'].includes(service.id)?1:null,components:[]}));}
module.exports={pricingServiceOfferings,isServiceOffering,selectedServiceIds,serviceQuoteLines,reconcileServiceLines};
