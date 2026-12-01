import { createClient } from '@/lib/supabase/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'

const svc = () => createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const num = (x: unknown) => Number(x ?? 0)

export async function GET(request: NextRequest) {
  const session = await createClient()
  const { data: { user } } = await session.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const orderId = new URL(request.url).searchParams.get('order_id')
  if (!orderId) return NextResponse.json({ error: 'order_id is required' }, { status: 400 })
  const service = svc()
  const { data: order, error: orderError } = await service.from('orders')
    .select('id,order_number,created_at,line_items,customer_name').eq('id',orderId).maybeSingle()
  if (orderError || !order) return NextResponse.json({ error: orderError?.message || 'Order not found' }, { status: 404 })
  const { data: confirmed, error: confirmationsError } = await service.from('oc_bom_line_confirmations')
    .select('*').eq('order_id',orderId)
  if (confirmationsError) return NextResponse.json({error: confirmationsError.message, migration: '206'}, {status: 503})
  const { data: standardProducts, error: productsError } = await service.from('product_master').select('id,product_code,product_name')
  if (productsError) return NextResponse.json({error:productsError.message},{status:500})
  const productByCode = new Map((standardProducts || []).map(p => [String(p.product_code).trim().toUpperCase(), p]))
  const { data: boms, error: bomError } = await service.from('bom_master')
    .select('id,product_id,bom_kind,customized_item_id,customized_item_config_id,rev_no,rows,created_at,locked_by_oc')
  if (bomError) return NextResponse.json({error:bomError.message},{status:500})
  const allIds = new Set<string>()
  for (const b of boms ?? []) for (const r of (Array.isArray(b.rows) ? b.rows : [])) if (r.item_id) allIds.add(String(r.item_id))
  const inventoryRows: any[] = []
  for (const idGroup of Array.from(allIds).reduce<string[][]>((groups, id, idx) => {
    if (idx % 150 === 0) groups.push([]); groups[groups.length-1].push(id); return groups
  }, [])) {
    const { data, error } = await service.from('inventory_items')
      .select('id,item_code,item_name,current_stock,reserved_stock,available_stock,inventory_uoms(abbreviation),inventory_fulfillment_methods(name),inventory_item_types(name)')
      .in('id', idGroup)
    if (error) return NextResponse.json({error:error.message},{status:500})
    inventoryRows.push(...(data || []))
  }
  const inventory = new Map(inventoryRows.map(i=>[i.id,i]))
  const { data: units, error: unitsError } = await service.from('oc_bom_unit_assemblies')
    .select('confirmation_id,unit_number,assembly_order_id,assembly_orders(asm_number,status)')
    .in('confirmation_id', (confirmed ?? []).map(x=>x.id).length ? (confirmed ?? []).map(x=>x.id) : ['00000000-0000-0000-0000-000000000000'])
  if (unitsError) return NextResponse.json({error:unitsError.message},{status:500})
  // Source-linked OC allocations are authoritative for 214+.
  // reserved_qty is original allocation, issued_qty is converted coverage; do NOT
  // subtract both from demand. An issue transfers Reserved -> Issued and
  // leaves the uncovered shortage unchanged.
  const sourceBalances = new Map<string,{reserved:number,issued:number}>()
  const confirmedIds=(confirmed??[]).map(c=>c.id)
  for(let offset=0;offset<confirmedIds.length;offset+=150){
    const {data:rows,error:e}=await service.from('oc_component_source_reservations')
      .select('confirmation_id,bom_line_no,reserved_qty,issued_qty').in('confirmation_id',confirmedIds.slice(offset,offset+150))
    if(e)return NextResponse.json({error:e.message,migration:'208/214'},{status:503})
    for(const r of rows||[]){
      const key=`${r.confirmation_id}:${r.bom_line_no}`
      const v=sourceBalances.get(key)||{reserved:0,issued:0}
      v.reserved+=Math.max(0,num(r.reserved_qty)-num(r.issued_qty))
      v.issued+=num(r.issued_qty)
      sourceBalances.set(key,v)
    }
  }
  // Exact saved Planning needs; a candidate revision cannot have a need.
  const {data:needs,error:needsError}=await service.from('oc_customer_shortage_needs')
    .select('id,confirmation_id,bom_line_no,planning_confirmed,qty_to_order,preferred_method')
    .eq('order_id',orderId)
  if(needsError) return NextResponse.json({error:needsError.message,migration:'210'},{status:503})
  const needByLine=new Map((needs||[]).map(n=>[`${n.confirmation_id}:${n.bom_line_no}`,n]))
  const lines = (Array.isArray(order.line_items) ? order.line_items : []).map((line: any,index:number) => {
    const kind = line.productKind === 'customized' ? 'customized' : 'standard'
    const code = String(line.productCode ?? line.product_code ?? '').trim()
    const sourceProduct = productByCode.get(code.toUpperCase())
    const matching = (boms ?? []).filter(b => kind === 'customized'
      ? b.bom_kind === 'customized' && String(b.customized_item_id ?? '').trim().toUpperCase() === code.toUpperCase()
        && (!line.customConfigId || b.customized_item_config_id === line.customConfigId)
      : b.bom_kind !== 'customized' && !!sourceProduct && b.product_id === sourceProduct.id)
      .sort((a,b)=>String(a.rev_no).localeCompare(String(b.rev_no),undefined,{numeric:true}))
    const confirmedLine = (confirmed??[]).find(c=>c.line_index===index) ?? null
    // A stored confirmation is authoritative. Never silently switch it to a newer revision.
    const revisions = matching.map(b=>({id:b.id,rev_no:b.rev_no,locked_by_oc:b.locked_by_oc,
      components: (Array.isArray(confirmedLine?.component_snapshot) && confirmedLine?.bom_master_id === b.id ? confirmedLine.component_snapshot : (Array.isArray(b.rows) ? b.rows : [])).map((r:any,ri:number)=>{
        const item = inventory.get(r.item_id)
        const qty = num(r.qty) * (confirmedLine?.bom_master_id===b.id ? num(confirmedLine.order_qty) : num(line.quantity))
        const available = Math.max(0, num(item?.available_stock))
        const sourceKey = `${confirmedLine?.id}:${String(r.pos_no ?? r.line_no ?? r.bom_line_no ?? ri+1)}`
        const event = confirmedLine?.bom_master_id===b.id ? sourceBalances.get(sourceKey) : null
        const reserved = event?.reserved ?? 0
        const issued = event?.issued ?? 0
        return {id:String(r.item_id||ri), inventory_item_id:r.item_id, line_no:String(r.pos_no ?? r.line_no ?? r.bom_line_no ?? ri+1),
          item_code:item?.item_code ?? r.item_code ?? '',item_name:item?.item_name ?? r.item_name ?? '',
          required_qty:qty,uom:item?.inventory_uoms?.abbreviation ?? r.uom ?? null,
          bom_uom:r.uom ?? null,available_qty:available,reserved_qty:reserved,issued_qty:issued,
          shortage_qty:Math.max(0,qty-issued-reserved),preferred_method:item?.inventory_fulfillment_methods?.name ?? null,
          item_type:item?.inventory_item_types?.name ?? null,
          customer_shortage_need:confirmedLine?.bom_master_id===b.id
            ? needByLine.get(`${confirmedLine.id}:${String(r.pos_no ?? r.line_no ?? r.bom_line_no ?? ri+1)}`) ?? null : null}
      })}))
    const unitsForLine=(units??[]).filter((u:any)=>u.confirmation_id===confirmedLine?.id)
    return { index,line_type:line.lineType ?? 'product', finished_item_id:code,
      description:line.productDescription ?? line.description ?? sourceProduct?.product_name ?? code,
      quantity:num(line.quantity),kind,bom_status:matching.length?'BOM available':'BOM not yet available',
      confirmed:!!confirmedLine,confirmation_id:confirmedLine?.id ?? null,
      confirmed_bom_id:confirmedLine?.bom_master_id ?? null,confirmed_rev_no:confirmedLine?.bom_rev_no ?? null,
      revisions, units:unitsForLine }
  }).filter((l:any)=>l.line_type !== 'component')
  return NextResponse.json({order,lines})
}
