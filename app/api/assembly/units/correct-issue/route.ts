import {NextRequest,NextResponse} from 'next/server'
import {createClient} from '@/lib/supabase/server'
import {createClient as createServiceClient} from '@supabase/supabase-js'
export async function GET(req:NextRequest){
 const client=await createClient()
 const {data:{user}}=await client.auth.getUser()
 if(!user)return NextResponse.json({error:'Unauthorized'},{status:401})
 const id=req.nextUrl.searchParams.get('source_issue_id')
 if(!id)return NextResponse.json({error:'Saved issue ID required'},{status:400})
 const svc=createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.SUPABASE_SERVICE_ROLE_KEY!)
 const {data:issue,error:issueError}=await svc.from('oc_assembly_source_issues').select('*').eq('id',id).maybeSingle()
 if(issueError||!issue)return NextResponse.json({error:'Saved OC source issue not found.'},{status:404})
 const [{data:unit,error:unitError},{data:allSources,error:sourcesError},{data:effective,error:effectiveError},{data:corrections,error:correctionError}]=await Promise.all([
  svc.from('assembly_orders').select('id,asm_number,status').eq('id',issue.assembly_order_id).maybeSingle(),
  svc.from('oc_component_source_reservations').select('id,stock_source_id,reserved_qty,issued_qty,inventory_stock_sources(grn_number,heat_no,receipt_date,supplier_name,store_location)').eq('confirmation_id',issue.confirmation_id).eq('bom_line_no',issue.bom_line_no),
  svc.from('oc_assembly_effective_sources').select('reservation_id,quantity').eq('source_issue_id',issue.id),
  svc.from('oc_assembly_issue_corrections').select('id,reason,actor_id,created_at,old_sources,new_sources,current_stock_delta').eq('source_issue_id',issue.id).order('created_at',{ascending:true})
 ])
 if(unitError||sourcesError||effectiveError||correctionError)return NextResponse.json({error:'Could not verify source issue and its saved reservations.'},{status:503})
 if(!unit)return NextResponse.json({error:'Assembly unit missing'},{status:404})
 const sourceIds=(allSources||[]).map((s:any)=>s.stock_source_id)
 const {data:sourceKinds,error:sourceKindsError}=sourceIds.length
  ?await svc.from('inventory_stock_sources').select('id,opening_stock_txn_id').in('id',sourceIds)
  :{data:[],error:null}
 if(sourceKindsError)return NextResponse.json({error:sourceKindsError.message},{status:503})
 const openingBySource=new Map((sourceKinds||[]).map((s:any)=>[s.id,s.opening_stock_txn_id]))
 return NextResponse.json({issue,unit,sources:(allSources||[]).map((s:any)=>({...s,
   source_reference:openingBySource.get(s.stock_source_id)?`Opening Stock • ${String(openingBySource.get(s.stock_source_id)).slice(0,8)}`:(s.inventory_stock_sources?.grn_number||'Posted GRN'),
   remaining_reserved_qty:Math.max(0,Number(s.reserved_qty)-Number(s.issued_qty))})),effective:effective||[],corrections:corrections||[]})
}
