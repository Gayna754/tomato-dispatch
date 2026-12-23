const str={type:'string'}, num={type:'number'}, integer={type:'integer'}, obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required});
const coord=obj({lat:num,lng:num});
const order=obj({id:str,status:{type:'string',enum:['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']},total:integer,
  paid:{type:'boolean'},rider_id:{type:['string','null']},eta_seconds:{type:['integer','null']}});
const param=name=>({name,in:'path',required:true,schema:str});
const ref=name=>({$ref:'#/components/schemas/'+name});
const operation=(summary,{body,params=[],response={type:'object'},publicRoute=false,media='application/json'}={})=>({
  summary,security:publicRoute?[]:[{bearerAuth:[]}],parameters:params,
  ...(body?{requestBody:{required:true,content:{'application/json':{schema:body}}}}:{}),
  responses:{200:{description:'Success',content:{[media]:{schema:response}}},201:{description:'Created',content:{'application/json':{schema:response}}},
    400:{description:'Invalid request',content:{'application/json':{schema:ref('Error')}}},
    401:{description:'Unauthorized'},403:{description:'Forbidden'},404:{description:'Not found'},409:{description:'Conflict'}}});
export const openapi={
  openapi:'3.1.0',info:{title:'Tomato Dispatch API',version:'1.0.0'},
  components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer',bearerFormat:'JWT'}},
    schemas:{Order:order,Error:obj({error:obj({code:str,message:str})})}},
  paths:{
    '/api/orders':{post:operation('Create an order as customer',{body:obj({restaurant_id:str,total:integer,location:coord}),
      params:[{name:'Idempotency-Key',in:'header',required:true,schema:str}],response:ref('Order')})},
    '/api/orders/{id}':{get:operation('Get authorized order',{params:[param('id')],response:ref('Order')})},
    '/api/orders/{id}/status':{post:operation('Transition order status',{params:[param('id')],body:obj({status:str}),response:ref('Order')})},
    '/api/orders/{id}/track':{get:operation('Subscribe to tracking events (SSE)',{params:[param('id')],media:'text/event-stream',response:str})},
    '/api/riders/{id}/location':{post:operation('Update rider location',{params:[param('id')],body:coord})},
    '/api/riders/{id}/offers':{get:operation('List active offers',{params:[param('id')],response:obj({offers:{type:'array',items:obj({offer_id:str,order_id:str})}})})},
    '/api/riders/{id}/offers/{offerId}/accept':{post:operation('Accept unexpired offer',{params:[param('id'),param('offerId')],response:ref('Order')})},
    '/api/payments/webhook':{post:operation('Signed payment event',{publicRoute:true,params:[{name:'X-Signature',in:'header',required:true,schema:str}],
      body:obj({id:str,type:{const:'payment.succeeded'},data:obj({order_id:str,amount:integer})})})},
    '/api/support/ask':{post:operation('Grounded order support',{body:obj({question:str,order_id:str})})},
    '/api/eval/actors':{post:operation('Create test actors when enabled',{publicRoute:true,body:obj({riders:integer,restaurants:integer,customers:integer,near:coord,rider_capacity:integer})})}
  }
};
