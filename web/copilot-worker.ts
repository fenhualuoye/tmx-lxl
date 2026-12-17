import {countTokens,setMergeCacheSize} from 'gpt-tokenizer/encoding/o200k_base'
import {countCopilot} from './copilot-count.mjs'

// Keep the vocabulary loaded between requests, without caching fragments of conversations.
setMergeCacheSize(0)
self.onmessage=({data})=>{
  try{
    self.postMessage({id:data.id,result:countCopilot(data.payload,countTokens)})
  }catch{
    self.postMessage({id:data.id,result:null})
  }
}
