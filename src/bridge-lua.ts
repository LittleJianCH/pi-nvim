// Data travels as msgpack arguments, never interpolated into Lua or Ex.
export const machineRootLua = String.raw`
local uv = vim.uv
local root = assert(uv.fs_realpath('.'))
local sec, usec = uv.gettimeofday()
return {root, sec * 1000 + usec / 1000}
`;

export const bridgeLua = String.raw`
local root, r, deadline, remote = ...
local api, uv, fn = vim.api, vim.uv, vim.fn
local sec, usec = uv.gettimeofday()
assert(sec * 1000 + usec / 1000 < deadline, 'Expired bridge request')
local prefix = root == '/' and '/' or root .. '/'
local function inside(path)
  return path and (path == root or path:sub(1, #prefix) == prefix)
end
local function file(path, allowNew)
  if #path > 4096 or path:find('%c') or not inside(path) then return false end
  local real = uv.fs_realpath(path)
  if real then
    local stat = uv.fs_stat(real)
    return inside(real) and stat and stat.type == 'file'
  end
  -- New buffers may not yet exist. Do not treat dangling links as new.
  local _, _, code = uv.fs_lstat(path)
  return allowNew and code == 'ENOENT' and inside(uv.fs_realpath(vim.fs.dirname(path)))
end
local function allowed(b)
  if not api.nvim_buf_is_valid(b) or not vim.bo[b].buflisted or vim.bo[b].buftype ~= '' then return false end
  local name = api.nvim_buf_get_name(b)
  return name == '' or file(name, true)
end
local function positive(n)
  assert(type(n) == 'number' and n >= 1 and n <= 2147483647 and math.floor(n) == n, 'Invalid position')
  return n
end
local function info(b)
  return {buffer=b, path=api.nvim_buf_get_name(b), modified=vim.bo[b].modified,
    loaded=api.nvim_buf_is_loaded(b), filetype=vim.bo[b].filetype:sub(1,128), total=api.nvim_buf_line_count(b)}
end
local tool = r.tool
if tool == 'buffers' then
  local out, bytes = {}, 0
  for _, b in ipairs(api.nvim_list_bufs()) do
    if allowed(b) then
      local entry = info(b)
      bytes = bytes + #entry.path
      if #out >= 100 or bytes > 65536 then return {buffers=out,truncated=true} end
      table.insert(out, entry)
    end
  end
  return {buffers=out,truncated=false}
end
local b = (tool == 'buffer' and r.buffer and positive(r.buffer)) or api.nvim_get_current_buf()
assert(allowed(b) and api.nvim_buf_is_loaded(b), 'Expected a loaded normal listed buffer within editor root')
local mode = api.nvim_get_mode().mode
local function context()
  local data = info(b)
  local cursor = api.nvim_win_get_cursor(0)
  data.mode, data.line, data.column = mode, cursor[1], cursor[2]+1
  return data
end
if tool == 'context' or tool == 'selection' then
  local ctx = context()
  local kind = ({v='v', V='V', ['\022']='\022', s='v', S='V', ['\019']='\022'})[mode]
  if not kind then
    assert(tool ~= 'selection', 'No active visual selection')
    return ctx
  end
  local a, z = fn.getpos('v'), fn.getpos('.')
  local range = {start=math.min(a[2],z[2]), ['end']=math.max(a[2],z[2]), mode=mode}
  if tool == 'context' then ctx.selection = range; return ctx end
  assert(range['end'] - range.start < 500 and api.nvim_buf_get_offset(b,range['end']) - api.nvim_buf_get_offset(b,range.start-1) <= 65536, 'Selection too large')
  range.text = table.concat(fn.getregion(a,z,{type=kind,exclusive=vim.o.selection=='exclusive'}),'\n')
  assert(#range.text <= 65536, 'Selection too large')
  return range
end
local total = api.nvim_buf_line_count(b)
if tool == 'buffer' then
  local start, last = positive(r.start or 1), math.min(positive(r['end'] or total),total)
  assert(start <= last, 'Invalid buffer range')
  local stop = math.min(start+499,last)
  local offset = api.nvim_buf_get_offset(b,start-1)
  while stop >= start and api.nvim_buf_get_offset(b,stop)-offset > 65536 do stop = stop-1 end
  assert(stop >= start, 'Line too long')
  return {buffer=b,path=api.nvim_buf_get_name(b),start=start,['end']=stop,
    lines=api.nvim_buf_get_lines(b,start-1,stop,true),truncated=stop<last}
elseif tool == 'diagnostics' then
  local out, bytes = {}, 0
  for _, d in ipairs(vim.diagnostic.get(b)) do
    bytes = bytes + #d.message
    if #out >= 100 or bytes > 65536 then return {diagnostics=out,truncated=true} end
    table.insert(out,{line=d.lnum+1,column=d.col+1,severity=d.severity,message=d.message})
  end
  return {diagnostics=out,truncated=false}
elseif tool == 'diff' then
  local path = api.nvim_buf_get_name(b)
  assert(file(path,false), 'Diff requires an existing file')
  local limit = 512*1024
  assert(api.nvim_buf_get_offset(b,total) <= limit and total <= 50000, 'Buffer too large for diff')
  local expected = assert(uv.fs_stat(path))
  assert(expected.size <= limit, 'File too large for diff')
  local fd = assert(uv.fs_open(path,'r',0))
  local actual = uv.fs_fstat(fd)
  local disk
  if actual and actual.type == 'file' and actual.dev == expected.dev and actual.ino == expected.ino and file(path,false) then
    disk = uv.fs_read(fd,limit+1,0)
  end
  uv.fs_close(fd)
  assert(disk and #disk <= limit and not disk:find('%z'), 'Expected a small text file')
  if vim.bo[b].fileformat == 'dos' then disk = disk:gsub('\r\n','\n') end
  local lines = api.nvim_buf_get_lines(b,0,-1,true)
  local live = table.concat(lines,'\n')
  if vim.bo[b].endofline and not (disk == '' and live == '' and not vim.bo[b].modified) then live = live .. '\n' end
  local diff = (vim.text.diff or vim.diff)(disk,live,{ctxlen=3})
  return {diff=diff:sub(1,65536),truncated=#diff>65536}
end

assert(mode == 'n' and fn.getcmdwintype() == '' and not api.nvim_get_mode().blocking, 'Navigation requires normal mode')
if tool == 'quickfix' then
  assert(vim.islist(r.items) and #r.items <= 100, 'Invalid quickfix list')
  local items = {}
  for i, item in ipairs(r.items) do
    assert(positive(item.line) <= total and type(item.text)=='string' and #item.text <= 2048, 'Invalid quickfix item')
    items[i] = {bufnr=b,lnum=item.line,col=positive(item.column or 1),text=item.text}
  end
  assert(fn.setqflist({},' ',{title='Pi',items=items}) == 0, 'Could not set quickfix list')
  return {count=#items}
end
local line, column = positive(r.line or (tool == 'open' and 1)), positive(r.column or 1)
if tool == 'open' then
  assert(inside(r.path) and not r.path:find('%c'), 'Invalid file path')
  if remote then r.path = assert(uv.fs_realpath(r.path), 'Cannot resolve file') end
  assert(file(r.path,false) and uv.fs_realpath(r.path)==r.path, 'Expected a file within editor root')
  assert(uv.fs_stat(r.path).size <= 8*1024*1024, 'File too large')
  assert(vim.bo[b].bufhidden == '' or vim.bo[b].bufhidden == 'hide', 'Cannot safely hide buffer')
  local before = api.nvim_list_bufs()
  local target = positive(fn.bufadd(r.path))
  assert(api.nvim_buf_get_name(target)==r.path and vim.bo[target].buftype == '', 'Unexpected target buffer')
  if vim.list_contains(before,target) then
    assert(allowed(target), 'Expected a normal listed buffer')
  else
    vim.bo[target].buflisted = true
  end
  if target ~= b then
    -- Only a numeric ID reaches Ex. Suppress autocommands, swap creation,
    -- modelines and automatic writes while switching, preserving unsaved text.
    local saved = {modelines=vim.o.modelines,autowrite=vim.o.autowrite,autowriteall=vim.o.autowriteall}
    vim.o.modelines, vim.o.autowrite, vim.o.autowriteall = 0, false, false
    local ok, err = pcall(api.nvim_cmd,{cmd='buffer',args={target},mods={hide=true,noautocmd=true,noswapfile=true}}, {})
    for k,v in pairs(saved) do vim.o[k]=v end
    assert(ok,err)
    b = api.nvim_get_current_buf()
    assert(b==target and allowed(b), 'Could not open target buffer')
    total = api.nvim_buf_line_count(b)
  end
elseif tool ~= 'jump' and tool ~= 'highlight' then
  error('Unknown bridge tool')
end
assert(line <= total, 'Line out of range')
if tool == 'highlight' then
  local last = positive(r['end'] or line)
  assert(line <= last and last <= total, 'Invalid highlight range')
  local ns = api.nvim_create_namespace('pinvim.agent.highlight')
  api.nvim_buf_clear_namespace(b,ns,0,-1)
  local id = api.nvim_buf_set_extmark(b,ns,line-1,0,{end_row=last,hl_group='Visual',hl_eol=true})
  vim.defer_fn(function() pcall(api.nvim_buf_del_extmark,b,ns,id) end,3000)
end
api.nvim_win_set_cursor(0,{line,column-1})
return context()
`;
