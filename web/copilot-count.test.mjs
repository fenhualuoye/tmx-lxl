import test from 'node:test'
import assert from 'node:assert/strict'
import {countTokens} from 'gpt-tokenizer/encoding/o200k_base'
import {countCopilot,prepareCopilot} from './copilot-count.mjs'

test('counts only visible user and assistant text, treating special markers literally',()=>{
  const turns=[{messages:[
    {id:'a',role:'user',text:'早安',hits:[]},
    {id:'b',role:'assistant',text:'<|endoftext|>',hits:[]},
    {id:'c',role:'unknown',text:'ignored',hits:[]},
    {id:'d',role:'assistant',text:'hidden',hits:['test']},
    {id:'e',role:'user',text:null,hits:[]},
    {id:'f',role:'assistant',text:'   ',hits:[]}
  ]},{messages:[{id:'g',role:'user',text:'hi there',hits:[]}]}]
  const payload=prepareCopilot(turns)
  assert.deepEqual(payload.messages.map(m=>m.id),['a','b','g'])
  const {byId,...summary}=countCopilot(payload,countTokens)
  assert.deepEqual({...byId},{a:2,b:7,g:2})
  assert.deepEqual(summary,{input:4,output:7,total:11,counted:3,all:7})
})

test('hiding a message removes its count and leaves missing directions unknown',()=>{
  const user={id:'1',role:'user',text:'hello',hits:[]}
  const assistant={id:'2',role:'assistant',text:'hi there',hits:[]}
  const get=()=>countCopilot(prepareCopilot([{messages:[user,assistant]}]),countTokens)
  assert.equal(get().total,3)
  user.hits=['test']
  assert.equal(get().input,null)
  assert.equal(get().total,2)
  assert.equal(get().byId['1'],undefined)
  assistant.text=null
  const {byId,...summary}=get()
  assert.deepEqual(Object.keys(byId),[])
  assert.deepEqual(summary,{input:null,output:null,total:null,counted:0,all:2})
})
