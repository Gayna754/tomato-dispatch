import {classifyIntent} from './intent.js';
// A bounded tool loop. The model never receives database access or authority to change orders.
export function classify(order) {
  if(order.status==='READY'&&!order.rider_id) return 'awaiting_rider';
  if(order.rider_location&&!order.rider_location.online) return 'rider_location_stale';
  if(order.status==='PLACED') return 'awaiting_payment_or_restaurant';
  if(order.status==='ACCEPTED') return 'food_preparation';
  return 'no_verified_delay';
}
export async function answer(question,orderId,lookup) {
  let order;
  const getOrder=id=>{if(id!==orderId) throw new Error('Order outside support scope'); return order=lookup(id);};
  // Always execute the authorized tool before contacting a model.
  order=getOrder(orderId);
  const reason=classify(order);
  const intent=classifyIntent(question);
  const fallback=()=>{
    const messages={awaiting_rider:'Food is ready and is waiting for a rider to accept.',
      rider_location_stale:'The rider has not sent a recent location update.',
      awaiting_payment_or_restaurant:'The order is waiting for payment or restaurant acceptance.',
      food_preparation:'The restaurant is preparing the order.',
      no_verified_delay:'There is no verified delay reason in the current order data.'};
    return intent==='delay' ? 'Status: '+order.status+'. '+messages[reason] :
      'Your order is '+order.status+'.'+(order.eta_seconds==null?' An ETA is not available yet.':' Estimated travel time: '+order.eta_seconds+' seconds.');
  };
  // A model may select the read-only tool. Its prose is never trusted for facts.
  let mode='local_naive_bayes';
  if(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL) {
    try {
      const tools=[{type:'function',function:{name:'get_order',description:'Read the authorized order',parameters:{
        type:'object',properties:{order_id:{type:'string'}},required:['order_id'],additionalProperties:false}}}];
      const messages=[{role:'system',content:'Use get_order for the supplied order ID. Never infer facts.'},
        {role:'user',content:JSON.stringify({question,order_id:orderId})}];
      const r=await fetch('https://api.openai.com/v1/chat/completions',{
        method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
        signal:AbortSignal.timeout(4000),body:JSON.stringify({model:process.env.OPENAI_MODEL,
          messages,tools,
          tool_choice:{type:'function',function:{name:'get_order'}}})});
      if(r.ok) {
        const call=(await r.json()).choices?.[0]?.message?.tool_calls?.[0];
        if(call?.function?.name==='get_order') {
          const verified=getOrder(JSON.parse(call.function.arguments).order_id);
          // Return tool results to the model in the required tool message format.
          const message={role:'assistant',content:null,tool_calls:[call]};
          const completion=await fetch('https://api.openai.com/v1/chat/completions',{
            method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
            signal:AbortSignal.timeout(4000),body:JSON.stringify({model:process.env.OPENAI_MODEL,
              tools,messages:[...messages,message,{role:'tool',tool_call_id:call.id,
                  content:JSON.stringify({order:verified,delay_reason:classify(verified)})}]})});
          if(completion.ok) mode='model_tool_call';
        }
      }
    } catch { /* deterministic grounded fallback */ }
  }
  return {answer:fallback(),intent,delay_reason:reason,tools_used:['get_order'],mode,order};
}
