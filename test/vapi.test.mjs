import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createVapi } from '../src/vapi.mjs'

const context={orderId:'ship_x',revision:4}
const input={number:'+12025550199',po:'PO-103',readyG:125250,orderedG:150000,...context}
const config={
  apiKey:'test-only-key', assistantId:'assistant_1',phoneNumberId:'phone_1',
  webhookSecret:'vapi-test-only',fetchImpl:async()=>{throw Error('Unexpected network request')}
}
const headers={authorization:'Bearer '+config.webhookSecret}
const stored={callId:'call_x',...context}
const call={id:stored.callId,assistantId:config.assistantId,phoneNumberId:config.phoneNumberId,
  assistantOverrides:{variableValues:context},customer:{number:input.number}}
const tool=(choice='2')=>({id:'tool_x',type:'function',function:{name:'record_resolution',arguments:{choice}}})
const body=(fields={})=>Buffer.from(JSON.stringify({message:{
  type:'tool-calls',timestamp:Date.now(),call,toolCallList:[tool()],
  artifact:{recordingUrl:'private',transcript:'secret response'},...fields
}}))

test('calling is disabled without the complete server configuration; invalid targets never dial', async()=>{
  let sent=false
  const cfg={...config,fetchImpl:async()=>{sent=true}}
  const disabled=createVapi({...cfg,webhookSecret:''})
  assert.equal(disabled.configured,false)
  await assert.rejects(disabled.start(input),{code:'VAPI_NOT_CONFIGURED'})
  const api=createVapi(cfg)
  await assert.rejects(api.start({...input,number:'invalid'}),{code:'INVALID_PHONE_NUMBER'})
  await assert.rejects(api.start({...input,revision:null}),{code:'INVALID_CALL_CONTEXT'})
  assert.equal(sent,false)
})

test('operator starts one mocked call with server-bound order variables, response is minimized',async()=>{
  const requests=[]
  const api=createVapi({...config,fetchImpl:async(url,init)=>{
    requests.push({url,init})
    return Response.json({id:stored.callId,customer:{number:input.number},transcript:'private'})
  }})
  assert.equal(requests.length,0)
  assert.deepEqual(await api.start(input),{callId:stored.callId})
  assert.equal(requests.length,1)
  const {url,init}=requests[0]
  assert.equal(url,'https://api.vapi.ai/call')
  assert.equal(init.method,'POST')
  assert.equal(init.headers.Authorization,'Bearer '+config.apiKey)
  assert.equal(init.redirect,'error')
  assert.deepEqual(JSON.parse(init.body),{
    assistantId:config.assistantId,phoneNumberId:config.phoneNumberId,customer:{number:input.number},
    assistantOverrides:{variableValues:{...context,po:input.po,readyKg:'125.25',orderedKg:'150'}}
  })
})

test('a timeout never redials or leaks the destination', async()=>{
  let sent=0
  const api=createVapi({...config,fetchImpl:async()=>{sent++;throw Error(input.number)}})
  await assert.rejects(api.start(input),{message:'VAPI_CALL_UNCERTAIN'})
  assert.equal(sent,1)
})

test('authenticated keypad tool responses stay pending confirmation and replay under a stable ID',()=>{
  const api=createVapi(config)
  for(const [choice,resolution] of [['1','final'],['2','partial'],['3','reweigh']]){
    const parsed=api.event(body({toolCallList:[tool(choice)]}),headers)
    assert.equal(parsed.type,'response')
    assert.equal(parsed.resolution,resolution)
    assert.equal(api.matches(parsed,stored),true)
    assert.equal(api.matches(parsed,{...stored,revision:5}),false)
    assert.equal(api.matches(parsed,{...stored,callId:'new_call'}),false)
    assert.equal(api.matches(parsed,{...stored,orderId:'other'}),false)
    assert.doesNotMatch(JSON.stringify(parsed),/private|secret|12025550199/)
    const retry=tool(choice)
    retry.id='tool_retry'
    retry.function.arguments=JSON.stringify(retry.function.arguments)
    const repeated=api.event(body({toolCallList:[retry]}),headers)
    assert.equal(parsed.eventId,repeated.eventId)
    assert.equal(api.reply(parsed,true).results[0].toolCallId,'tool_x')
    assert.match(api.reply(parsed,true).results[0].result,/Confirmation is still required/)
  }
})

test('completion, no answer, transcript, stale revision and forged tools cannot grant approval',()=>{
  const api=createVapi(config)
  assert.throws(()=>api.event(body(),{}),{status:401})
  assert.throws(()=>api.event(body(),{authorization:'Bearer wrong'}),{status:401})
  assert.throws(()=>api.event(body({timestamp:Date.now()+500000}),headers),{status:400})
  const other=api.event(body({call:{...call,assistantId:'other'}}),headers)
  assert.equal(api.matches(other,stored),false)
  assert.equal(api.event(body({type:'transcript'}),headers),null)
  for(const reason of ['assistant-ended-call','customer-did-not-answer']){
    const ended=api.event(body({type:'end-of-call-report',endedReason:reason,analysis:{successEvaluation:'true'}}),headers)
    assert.equal(ended.type,'pending')
    assert.equal(ended.resolution,null)
  }
  const forged=tool()
  forged.function.arguments.orderId='other'
  for(const list of [[forged],[tool('approve')],[tool(),{...tool('3'),id:'tool_y'}]]){
    const bad=api.event(body({toolCallList:list}),headers)
    assert.equal(bad.type,'ignored')
    assert.equal(api.reply(bad,true).results.length,list.length)
    assert.equal(api.matches(bad,stored),false)
  }
})
