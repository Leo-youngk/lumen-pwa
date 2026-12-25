// Operate on exact, application-owned block keys only. A branch receives an independent
// copy of each rendered surface; older conversation IDs and unrelated local data survive.
type SmallStore = Pick<Storage,'getItem'|'setItem'|'removeItem'>
export function branchSurfaces(oldId:string, newId:string, pairs:readonly (readonly [string,string])[], store:SmallStore) {
  for (const [from,to] of pairs) for(let ordinal=0;ordinal<8;ordinal++) {
    try {
      const value=store.getItem(`iui:${oldId}:${from}:${ordinal}`)
      if(value!==null && value.length<=32768) store.setItem(`iui:${newId}:${to}:${ordinal}`,value)
    }catch{return} // private browsing or no remaining quota
  }
}
export function forgetSurfaces(conversation:string, messages:readonly string[], store:SmallStore) {
  for(const id of messages)for(let ordinal=0;ordinal<8;ordinal++) {
    try{store.removeItem(`iui:${conversation}:${id}:${ordinal}`)}catch{return}
  }
}
