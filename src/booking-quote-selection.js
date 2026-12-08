// Publishing always uses the canonical booking selection, never a client price proposal.
function quoteSelection(sr,{proposalRevision}={}){
 if(proposalRevision!==undefined)throw new Error('Price negotiation is no longer available. Reload the booking quote.');
 return sr.order?require('./service-offerings').reconcileServiceLines(sr.items,sr.order):sr.items;
}
function syncOrderSelection(sr){
 if(!sr.order)return;
 const order=structuredClone(sr.order);
 const selected=sr.items.filter(item=>item.serviceId.startsWith('svc-')).map(item=>item.serviceId.slice(4)).filter(id=>id!=='general');
 order.services=selected.filter(id=>['dj','mc','rental'].includes(id));
 order.music={...order.music,serviceChoices:structuredClone(order.music?.serviceChoices||{})};
 for(const id of new Set([...Object.keys(order.music.serviceChoices),...selected.filter(id=>!['dj','mc','rental'].includes(id))]))order.music.serviceChoices[id]={...order.music.serviceChoices[id],requested:selected.includes(id)};
 order.rental={...order.rental,requested:selected.includes('rental')};
 order.equipment=sr.items.filter(item=>!item.serviceId.startsWith('svc-')).map(item=>({id:item.serviceId,name:item.name,quantity:item.quantity}));
 order.music={...order.music,djRequested:order.services.includes('dj'),mcRequested:order.services.includes('mc')};
 sr.order=order;
 if(sr.event)sr.event={...sr.event,services:order.services};
}
module.exports={quoteSelection,syncOrderSelection};
