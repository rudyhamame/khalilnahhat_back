const {z}=require('zod');
// Empty and missing numbers must not be coerced into valid zero prices.
const number=()=>z.preprocess(value=>value===null||typeof value==='string'&&!value.trim()?undefined:value,z.coerce.number().finite());
const serviceRequestQuoteSchema=z.object({
 negotiationRevision:z.number().int().min(0).optional(),proposalRevision:z.number().int().min(1).optional(),quoteRevision:z.number().int().min(0).optional(),
 items:z.array(z.object({serviceId:z.string().trim().min(1),unitPrice:number().pipe(z.number().min(0))})).min(1),
 adminNote:z.string().trim().optional().default(''),
 validDays:number().pipe(z.number().int().min(1).max(60)),taxPercent:number().pipe(z.number().min(0).max(30)),depositAmount:number().pipe(z.number().min(0)),
 discountType:z.enum(['amount','percent']),discountValue:number().pipe(z.number().min(0)),
 paymentInstructions:z.string().trim().min(1).max(1000),paymentOptions:z.array(z.enum(['etransfer','cheque','bank_transfer','other'])).min(1).max(4),
 etransferEmail:z.union([z.literal(''),z.string().trim().email().max(254)]).optional(),
}).superRefine((value,ctx)=>{if(value.paymentOptions.includes('etransfer')&&!value.etransferEmail)ctx.addIssue({code:'custom',path:['etransferEmail'],message:'Enter the email address that receives the e-transfer.'});});
module.exports={serviceRequestQuoteSchema};
