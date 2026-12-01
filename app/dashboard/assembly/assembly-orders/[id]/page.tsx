 'use client'
import React,{useState} from 'react'
import Link from 'next/link'
import {useParams} from 'next/navigation'
import useSWR from 'swr'
const fetcher=async(u:string)=>{const r=await fetch(u);const j=await r.json();if(!r.ok)throw Error(j.error||'Could not load unit');return j}
export default function AssemblyUnitDetail(){
 const {id}=useParams<{id:string}>();const {data,error,isLoading,mutate}=useSWR(`/api/assembly/units?id=${encodeURIComponent(id)}`,fetcher)
 const [busy,setBusy]=useState(false),[actionError,setActionError]=useState('')
 const [correction,setCorrection]=useState<any>(null)
 const [correctionBusy,setCorrectionBusy]=useState(false)
 const [correctionError,setCorrectionError]=useState('')
 const [correctionReason,setCorrectionReason]=useState('')
 const [correctionQty,setCorrectionQty]=useState<Record<string,string>>({})
 async function openCorrection(sourceIssueId:string){
   setCorrectionError('');setCorrectionBusy(true)
   try{
     const r=await fetch(`/api/assembly/units/correct-issue?source_issue_id=${encodeURIComponent(sourceIssueId)}`)
     const j=await r.json();if(!r.ok)throw Error(j.error||'Unable to load saved source issue')
     if(j.unit.status==='Completed')throw Error('Completed units cannot be corrected.')
     setCorrection(j);setCorrectionReason('')
     setCorrectionQty(Object.fromEntries((j.sources||[]).map((x:any)=>[x.id,String((j.effective||[]).find((e:any)=>e.reservation_id===x.id)?.quantity||'')])))
   }catch(e:any){setCorrectionError(e.message)}finally{setCorrectionBusy(false)}
 }
 async function saveCorrection(){
   if(!correction || !correctionReason.trim()){setCorrectionError('Reason is required.');return}
   const sources=correction.sources.map((s:any)=>({reservation_id:s.id,qty:Number(correctionQty[s.id]||0)})).filter((x:any)=>x.qty>0)
   if(sources.some((x:any)=>!Number.isFinite(x.qty))){setCorrectionError('Enter valid source quantities.');return}
   if(!window.confirm('Correct the recorded handover for this one unit? The saved original will be retained and only the stock difference posted.'))return
   setCorrectionBusy(true);setCorrectionError('')
   try{
     const r=await fetch('/api/assembly/units/source-transaction',{method:'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({operation:'correct',source_issue_id:correction.issue.id,expected_version:correction.issue.correction_version,
       sources,reason:correctionReason,request_key:crypto.randomUUID()})})
     const j=await r.json();if(!r.ok)throw Error(j.error||'Correction failed')
     setCorrection(null);await mutate()
   }catch(e:any){setCorrectionError(e.message)}finally{setCorrectionBusy(false)}
 }

 const unit=data?.unit;const components=data?.components||[];const issues=data?.issues||[];const corrections=data?.corrections||[]
 async function complete(){if(!unit||!window.confirm(`Complete ${unit.asm_number}, Unit ${unit.unit_number}? Confirm this exact unit has been physically assembled.`))return
 setBusy(true);setActionError('');try{const r=await fetch('/api/assembly/units/complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({assembly_order_id:id})});const j=await r.json();if(!r.ok)throw Error(j.error||'Completion failed');await mutate()}catch(e:any){setActionError(e.message)}finally{setBusy(false)}}
 return <main className="p-6 bg-gray-50 min-h-screen text-gray-900"><Link href="/dashboard/assembly/assembly-orders" className="text-blue-700 underline text-sm">Back to Assembly Orders</Link>{error&&<p role="alert" className="text-red-700 mt-4">{error.message}</p>}{isLoading&&<p className="mt-4">Loading saved order…</p>}{unit&&<div className="bg-white border rounded-xl p-5 mt-4"><h1 className="text-xl font-bold">{unit.asm_number} · Unit {unit.unit_number}</h1><div className="grid md:grid-cols-3 gap-4 my-5 text-sm"><div><b>OC / Product line</b><p>{unit.oc_number} / Line {unit.line_no}</p></div><div><b>Product</b><p>{unit.product_code} · {unit.product_name}</p></div><div><b>Confirmed BOM</b><p>{unit.bom_id} · Rev {unit.bom_rev}</p></div></div>
 <div className="flex items-center gap-4"><b>Completion: {unit.completed?'Completed':'Not completed'}</b>{unit.completed&&<span className="text-xs text-gray-600">By {unit.completed_by||'—'} · {unit.completed_at?new Date(unit.completed_at).toLocaleString('en-IN'):'—'}</span>}{!unit.completed&&<button disabled={busy} onClick={complete} className="bg-blue-700 text-white rounded px-4 py-2 disabled:opacity-50">{busy?'Checking…':'Complete Assembly'}</button>}</div>{actionError&&<p role="alert" className="mt-3 text-red-700">{actionError}</p>}
 <h2 className="font-semibold mt-6 mb-2">Required components for this unit</h2><div className="overflow-x-auto"><table className="min-w-full text-sm text-left"><thead className="bg-gray-100"><tr>{['BOM Line No.','Component / Part','Component Code','Required Qty per unit','UOM','Issued Qty','Remaining Qty'].map(x=><th className="p-3" key={x}>{x}</th>)}</tr></thead><tbody>{components.map((c:any,i:number)=><tr className="border-t" key={i}><td className="p-3">{c.line_no}</td><td className="p-3">{c.name}</td><td className="p-3">{c.code}</td><td className="p-3">{c.required}</td><td className="p-3">{c.uom}</td><td className="p-3">{c.issued}</td><td className="p-3 font-medium">{c.remaining}</td></tr>)}</tbody></table></div>
 <h2 className="font-semibold mt-6 mb-2">Saved issue and source history</h2>{issues.length?<div className="overflow-x-auto"><table className="min-w-full text-sm text-left"><thead className="bg-gray-100"><tr>{['Component','Original issued','Effective issued','Stock source','Actor','Time','Action'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{issues.map((x:any)=><tr key={x.id} className="border-t"><td className="p-3">{x.component_code}</td><td className="p-3">{x.issued_qty}</td><td className="p-3 font-semibold">{x.source_verified ? x.effective_qty : Math.max(0,Number(x.issued_qty||0)-Number(x.returned_qty||0))}</td><td className="p-3">{x.lot_number||x.store_location||'Not recorded'}</td><td className="p-3">{x.issued_by||'Not recorded'}</td><td className="p-3">{x.created_at?new Date(x.created_at).toLocaleString('en-IN'):'—'}</td><td className="p-3">{!unit.completed && x.source_issue_id && <button type="button" disabled={correctionBusy} onClick={()=>openCorrection(x.source_issue_id)} className="text-blue-700 underline">Correct Assembly Issue</button>}</td></tr>)}</tbody></table></div>:<p className="text-gray-500 text-sm">No saved issue records for this unit.</p>}
 {corrections.length>0&&<div className="mt-4 rounded-lg border p-3"><h3 className="font-semibold">Saved corrections (original issues retained)</h3>{corrections.map((c:any)=><div key={c.id} className="text-xs border-t py-2">{new Date(c.created_at).toLocaleString('en-IN')} · {c.actor_id} · {c.reason} · Original sources: {JSON.stringify(c.old_sources)} · Actual sources: {JSON.stringify(c.new_sources)}</div>)}</div>}
 {correctionError&&<p role="alert" className="text-red-700 mt-3">{correctionError}</p>}
 {correction&&<div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"><div role="dialog" aria-modal="true" aria-label="Correct Assembly Issue" className="bg-white rounded-xl p-6 w-full max-w-3xl max-h-[90vh] overflow-auto space-y-4">
  <h2 className="text-xl font-bold">Correct Assembly Issue</h2>
  <p className="text-sm">{unit.asm_number} · Unit {unit.unit_number} · {unit.oc_number} / line {unit.line_no} · BOM Rev {unit.bom_rev} · BOM line {correction.issue.bom_line_no}</p>
  <p className="text-sm">Original recorded quantity: {correction.issue.quantity} · Recorded by {correction.issue.actor_id} on {new Date(correction.issue.created_at).toLocaleString('en-IN')}</p>
  <p className="text-sm text-gray-600">Enter the actual quantity for each reserved stock source. Leave all quantities blank to correct the recorded handover to zero.</p>
  <table className="w-full text-sm"><thead><tr><th className="text-left">Actual reserved stock source</th><th className="text-right">OC reservation still unused</th><th className="text-right">Original effective quantity</th><th className="text-right">Corrected Qty issued</th></tr></thead><tbody>{correction.sources.map((s:any)=><tr className="border-t" key={s.id}><td className="py-3">{s.source_reference||s.inventory_stock_sources?.grn_number||'Posted receipt'} · {s.inventory_stock_sources?.heat_no||'No heat'} · {s.inventory_stock_sources?.supplier_name||''}</td><td className="text-right">{s.remaining_reserved_qty}</td><td className="text-right">{correction.effective.find((x:any)=>x.reservation_id===s.id)?.quantity||0}</td><td className="text-right"><input type="number" min="0" step="0.001" className="w-24 border rounded p-2" value={correctionQty[s.id]||''} onChange={e=>setCorrectionQty(old=>({...old,[s.id]:e.target.value}))}/></td></tr>)}</tbody></table>
  <label className="block text-sm font-semibold">Reason for correction <textarea rows={2} className="block w-full border rounded p-2 mt-2" value={correctionReason} onChange={e=>setCorrectionReason(e.target.value)} placeholder="What was actually handed over and why the recorded issue is wrong?"/></label>
  {correctionError&&<p role="alert" className="text-red-700 text-sm">{correctionError}</p>}
  <div className="flex justify-end gap-3"><button disabled={correctionBusy} onClick={()=>setCorrection(null)} className="border rounded px-4 py-2">Cancel</button><button disabled={correctionBusy||!correctionReason.trim()} onClick={saveCorrection} className="bg-blue-700 text-white rounded px-4 py-2">{correctionBusy?'Validating…':'Confirm Correction'}</button></div>
 </div></div>}

 </div>}</main>
}
