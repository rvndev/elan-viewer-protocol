-- Wireshark Lua dissector for the Core Brands / ELAN Viewer Protocol
-- TCP port 2198 (HomeLogic framing + 0x4eXX remote-UI engine)
-- UDP port 444  (LAN broadcast discovery)

local elan_viewer = Proto("elan_viewer", "ELAN Viewer Protocol")
local elan_disc = Proto("elan_discovery", "ELAN Viewer Discovery")

local OPCODES = {
    [0x000e] = "CHALLENGE_QUERY",
    [0x000f] = "CHALLENGE_ANSWER",
    [0x0010] = "PING",
    [0x0011] = "PONG",
    [0x001b] = "LOGIN",
    [0x001c] = "LOGIN_ANSWER",
    [0x4e20] = "VIEWER_REGISTER",
    [0x4e21] = "VIEWER_ACK",
    [0x4e8e] = "STYLE_OR_RESOURCE",
    [0x4e90] = "UI_READY",
    [0x4e91] = "ROOT_WINDOW",
    [0x4e92] = "UI_TREE",
    [0x4e93] = "ATTACH_CHILD",
    [0x4e94] = "SESSION_STATE",
    [0x4e95] = "LABEL_OR_ICON_UPDATE",
    [0x4e96] = "BOUNDS_UPDATE",
    [0x4e97] = "BATCH_BOUNDS_UPDATE",
    [0x4e98] = "STATE_ANIMATION",
    [0x4e99] = "BATCH_LAYOUT",
    [0x4e9a] = "BATCH_CHILD_LAYOUT",
    [0x4e9c] = "COMMIT_CONTAINER",
    [0x4e9d] = "ASSET_RESPONSE",
    [0x4ea3] = "MODAL_DIALOG",
    [0x4ea4] = "TEXT_INPUT_DIALOG",
    [0x4ea5] = "EMPTY_A5",
    [0x4ea8] = "BATCH_SIZING",
    [0x4ebc] = "DEVICE_INFO",
    [0x4ec1] = "LAYOUT_METRICS",
    [0x4ec2] = "CONFIG_METRICS",
    [0x4ec6] = "ASSET_CACHE_PROBE",
    [0x4ec7] = "ASSET_CACHE_PROBE_ALT",
    [0x4ec8] = "TIMER_PROGRESS",
    [0x4ecd] = "THEME_TABLE",
    [0x4ecf] = "EMPTY_CF",
    [0x4ee9] = "TOUCH_EVENT",
    [0x4eeb] = "ASSET_REQUEST",
    [0x4eec] = "DRAG_EVENT",
    [0x4ef0] = "TEXT_INPUT_REQUEST",
}

local f_flags         = ProtoField.uint16("elan_viewer.flags", "Flags / Count Prefix", base.DEC_HEX)
local f_opcode        = ProtoField.uint16("elan_viewer.opcode", "Opcode", base.HEX, OPCODES)
local f_len           = ProtoField.uint32("elan_viewer.length", "Payload Length", base.DEC)
local f_banner        = ProtoField.string("elan_viewer.banner", "Connect Banner")
local f_target_h      = ProtoField.uint32("elan_viewer.target_handle", "Target Handle", base.HEX)
local f_parent        = ProtoField.uint32("elan_viewer.parent_handle", "Parent Handle", base.HEX)
local f_ctrl          = ProtoField.uint32("elan_viewer.control_handle", "Control Handle", base.HEX)
local f_child         = ProtoField.uint32("elan_viewer.child_handle", "Child Handle", base.HEX)
local f_action        = ProtoField.uint32("elan_viewer.touch_action", "Touch Action", base.DEC, {
    [0] = "UP",
    [1] = "DOWN",
    [2] = "ALT",
})
local f_drag_state    = ProtoField.uint32("elan_viewer.drag_state", "Drag State", base.DEC, {
    [0] = "RELEASE",
    [1] = "ACTIVE",
})
local f_x             = ProtoField.int32("elan_viewer.x", "X", base.DEC)
local f_y             = ProtoField.int32("elan_viewer.y", "Y", base.DEC)
local f_w             = ProtoField.int32("elan_viewer.w", "Width", base.DEC)
local f_h             = ProtoField.int32("elan_viewer.h", "Height", base.DEC)
local f_anim_mode     = ProtoField.uint32("elan_viewer.anim_mode", "Animation Mode", base.HEX, {
    [0x00000001] = "ALPHA",
    [0x00000002] = "STATE",
    [0x00000004] = "VISIBILITY",
    [0x00200000] = "FLAG",
})
local f_anim_val      = ProtoField.uint32("elan_viewer.anim_value", "Animation Value", base.DEC_HEX)
local f_dur           = ProtoField.uint32("elan_viewer.duration_ms", "Duration (ms)", base.DEC)
local f_layout_action = ProtoField.uint32("elan_viewer.layout_action", "Layout Action", base.HEX, {
    [0x0001] = "SHOW",
    [0x0002] = "HIDE",
    [0x0004] = "STATE",
    [0x1000] = "REF",
})
local f_layout_p0     = ProtoField.uint32("elan_viewer.layout_param0", "Layout Param 0", base.DEC_HEX)
local f_layout_f8     = ProtoField.uint32("elan_viewer.layout_f8", "Layout F8", base.DEC_HEX)
local f_layout_f9     = ProtoField.uint32("elan_viewer.layout_f9", "Layout F9", base.DEC_HEX)
local f_count         = ProtoField.uint32("elan_viewer.item_count", "Item Count", base.DEC)
local f_batch_f       = ProtoField.uint32("elan_viewer.batch_flags", "Batch Flags", base.HEX)
local f_asset_type    = ProtoField.uint32("elan_viewer.asset_type", "Asset Type", base.DEC, {
    [2] = "JPEG",
})
local f_asset_size    = ProtoField.uint32("elan_viewer.asset_size", "Asset Size", base.DEC)
local f_timer1        = ProtoField.uint16("elan_viewer.timer_val1", "Timer Value 1 (ms)", base.DEC)
local f_timer2        = ProtoField.uint16("elan_viewer.timer_val2", "Timer Value 2 (ms)", base.DEC)
local f_payload       = ProtoField.bytes("elan_viewer.payload", "Payload")

elan_viewer.fields = {
    f_flags, f_opcode, f_len, f_banner, f_target_h, f_parent, f_ctrl, f_child,
    f_action, f_drag_state, f_x, f_y, f_w, f_h, f_anim_mode, f_anim_val, f_dur,
    f_layout_action, f_layout_p0, f_layout_f8, f_layout_f9, f_count, f_batch_f,
    f_asset_type, f_asset_size, f_timer1, f_timer2, f_payload,
}

local BANNER = "CONNECTSERVERHOST\r\n\r\n"

function elan_viewer.dissector(buffer, pinfo, tree)
    local total = buffer:len()
    if total == 0 then return end

    pinfo.cols.protocol = "ELAN_VIEWER"
    local offset = 0

    -- Handle initial ASCII greeting (including split banner segments)
    if total < #BANNER and buffer(0, total):string() == BANNER:sub(1, total) then
        pinfo.desegment_offset = 0
        pinfo.desegment_len = #BANNER - total
        return
    end
    if total >= #BANNER and buffer(0, #BANNER):string() == BANNER then
        local subtree = tree:add(elan_viewer, buffer(0, #BANNER), "ELAN Viewer Greeting")
        subtree:add(f_banner, buffer(0, #BANNER))
        offset = #BANNER
    end

    local names = {}
    if offset > 0 then
        table.insert(names, "CONNECTSERVERHOST")
    end
    while offset < total do
        if total - offset < 8 then
            pinfo.desegment_offset = offset
            pinfo.desegment_len = DESEGMENT_ONE_MORE_SEGMENT
            break
        end

        local flags = buffer(offset, 2):le_uint()
        local op = buffer(offset + 2, 2):le_uint()
        local plen = buffer(offset + 4, 4):le_uint()

        if plen > 16777216 then
            break
        end

        if total - offset - 8 < plen then
            pinfo.desegment_offset = offset
            pinfo.desegment_len = (offset + 8 + plen) - total
            break
        end

        local name = OPCODES[op] or string.format("0x%04x", op)
        table.insert(names, name)

        local frame_len = 8 + plen
        local subtree = tree:add(elan_viewer, buffer(offset, frame_len),
            string.format("ELAN Frame: %s (flags=%d, len=%d)", name, flags, plen))
        subtree:add_le(f_flags, buffer(offset, 2))
        subtree:add_le(f_opcode, buffer(offset + 2, 2))
        subtree:add_le(f_len, buffer(offset + 4, 4))

        if plen > 0 then
            local pbuf = buffer(offset + 8, plen)
            if op == 0x4ee9 and plen == 12 then
                subtree:add_le(f_parent, pbuf(0, 4))
                subtree:add_le(f_ctrl, pbuf(4, 4))
                subtree:add_le(f_action, pbuf(8, 4))
            elseif op == 0x4eec and plen == 20 then
                subtree:add_le(f_parent, pbuf(0, 4))
                subtree:add_le(f_ctrl, pbuf(4, 4))
                subtree:add_le(f_drag_state, pbuf(8, 4))
                subtree:add_le(f_x, pbuf(12, 4))
                subtree:add_le(f_y, pbuf(16, 4))
            elseif op == 0x4e93 and plen >= 8 and plen % 8 == 0 then
                local n = plen / 8
                for i = 0, n - 1 do
                    local esub = subtree:add(elan_viewer, pbuf(i * 8, 8), string.format("Attach[%d]", i))
                    esub:add_le(f_parent, pbuf(i * 8, 4))
                    esub:add_le(f_child, pbuf(i * 8 + 4, 4))
                end
            elseif (op == 0x4e96 or op == 0x4e97) and plen >= 20 and plen % 20 == 0 then
                local n = plen / 20
                for i = 0, n - 1 do
                    local o = i * 20
                    local esub = subtree:add(elan_viewer, pbuf(o, 20), string.format("Bounds[%d]", i))
                    esub:add_le(f_ctrl, pbuf(o, 4))
                    esub:add_le(f_x, pbuf(o + 4, 4))
                    esub:add_le(f_y, pbuf(o + 8, 4))
                    esub:add_le(f_w, pbuf(o + 12, 4))
                    esub:add_le(f_h, pbuf(o + 16, 4))
                end
            elseif op == 0x4e98 and plen >= 16 and plen % 16 == 0 then
                local n = plen / 16
                for i = 0, n - 1 do
                    local o = i * 16
                    local esub = subtree:add(elan_viewer, pbuf(o, 16), string.format("Anim[%d]", i))
                    esub:add_le(f_ctrl, pbuf(o, 4))
                    esub:add_le(f_anim_mode, pbuf(o + 4, 4))
                    esub:add_le(f_anim_val, pbuf(o + 8, 4))
                    esub:add_le(f_dur, pbuf(o + 12, 4))
                end
            elseif (op == 0x4e99 or op == 0x4e9a) and plen >= 12 then
                subtree:add_le(f_target_h, pbuf(0, 4))
                subtree:add_le(f_batch_f, pbuf(4, 4))
                local n = pbuf(8, 4):le_uint()
                subtree:add_le(f_count, pbuf(8, 4))
                for i = 0, n - 1 do
                    local o = 12 + i * 40
                    if o + 40 > plen then break end
                    local esub = subtree:add(elan_viewer, pbuf(o, 40), string.format("Layout[%d]", i))
                    esub:add_le(f_layout_action, pbuf(o, 4))
                    esub:add_le(f_layout_p0, pbuf(o + 4, 4))
                    esub:add_le(f_parent, pbuf(o + 8, 4))
                    esub:add_le(f_ctrl, pbuf(o + 12, 4))
                    esub:add_le(f_x, pbuf(o + 16, 4))
                    esub:add_le(f_y, pbuf(o + 20, 4))
                    esub:add_le(f_w, pbuf(o + 24, 4))
                    esub:add_le(f_h, pbuf(o + 28, 4))
                    esub:add_le(f_layout_f8, pbuf(o + 32, 4))
                    esub:add_le(f_layout_f9, pbuf(o + 36, 4))
                end
            elseif op == 0x4ea8 and plen >= 20 and plen % 20 == 0 then
                local n = plen / 20
                for i = 0, n - 1 do
                    local o = i * 20
                    local esub = subtree:add(elan_viewer, pbuf(o, 20), string.format("Sizing[%d]", i))
                    esub:add_le(f_ctrl, pbuf(o, 4))
                    esub:add_le(f_batch_f, pbuf(o + 8, 4))
                    esub:add_le(f_w, pbuf(o + 12, 4))
                    esub:add_le(f_h, pbuf(o + 16, 4))
                end
            elseif op == 0x4ec8 and plen >= 12 then
                subtree:add_le(f_ctrl, pbuf(0, 4))
                subtree:add_le(f_timer1, pbuf(8, 2))
                subtree:add_le(f_timer2, pbuf(10, 2))
            elseif op == 0x4e9d and plen >= 12 then
                subtree:add_le(f_ctrl, pbuf(0, 4))
                subtree:add_le(f_asset_type, pbuf(4, 4))
                subtree:add_le(f_asset_size, pbuf(8, 4))
                if plen > 12 then
                    subtree:add(f_payload, pbuf(12, plen - 12))
                end
            elseif (op == 0x4ef0 or op == 0x4ea4) and plen >= 4 then
                subtree:add_le(f_ctrl, pbuf(0, 4))
                if plen > 4 then
                    subtree:add(f_payload, pbuf(4, plen - 4))
                end
            elseif op == 0x4e92 and plen >= 4 then
                subtree:add_le(f_parent, pbuf(0, 4))
                if plen > 4 then
                    subtree:add(f_payload, pbuf(4, plen - 4))
                end
            elseif (op == 0x4e9c or op == 0x4eeb) and plen >= 4 then
                subtree:add_le(f_ctrl, pbuf(0, 4))
                if plen > 4 then
                    subtree:add(f_payload, pbuf(4, plen - 4))
                end
            else
                subtree:add(f_payload, pbuf)
            end
        end

        offset = offset + frame_len
    end

    if #names > 0 then
        pinfo.cols.info = table.concat(names, ", ")
    end
end

-- UDP 444 Discovery Dissector
local f_d_magic   = ProtoField.uint32("elan_discovery.magic", "Magic", base.HEX, {
    [0x00000001] = "QUERY_VIEWER",
    [0x00000002] = "REPLY_VIEWER",
    [0x00004847] = "QUERY_EXTENDED (GH)",
    [0x00004848] = "REPLY_EXTENDED (HH)",
})
local f_d_ip      = ProtoField.ipv4("elan_discovery.ip", "Controller IP")
local f_d_port    = ProtoField.uint16("elan_discovery.port", "Viewer Port", base.DEC)
local f_d_flags16 = ProtoField.uint16("elan_discovery.flags16", "Flags", base.HEX)
local f_d_flags32 = ProtoField.uint32("elan_discovery.flags", "Flags", base.HEX)
local f_d_name    = ProtoField.stringz("elan_discovery.name", "Controller Name")
local f_d_mac     = ProtoField.stringz("elan_discovery.mac", "MAC String")

elan_disc.fields = { f_d_magic, f_d_ip, f_d_port, f_d_flags16, f_d_flags32, f_d_name, f_d_mac }

function elan_disc.dissector(buffer, pinfo, tree)
    local len = buffer:len()
    if len < 8 then return 0 end

    local magic = buffer(0, 4):le_uint()
    if magic ~= 0x00000001 and magic ~= 0x00000002 and magic ~= 0x00004847 and magic ~= 0x00004848 then
        return 0
    end

    pinfo.cols.protocol = "ELAN_DISC"
    local subtree = tree:add(elan_disc, buffer(), "ELAN Viewer Discovery")
    subtree:add_le(f_d_magic, buffer(0, 4))

    if magic == 0x00000001 then
        pinfo.cols.info = "Discovery Query (Viewer)"
    elseif magic == 0x00004847 then
        pinfo.cols.info = "Discovery Query (Extended / GH)"
    elseif magic == 0x00000002 and len >= 40 then
        subtree:add(f_d_ip, buffer(4, 4))
        subtree:add_le(f_d_port, buffer(8, 2))
        subtree:add_le(f_d_flags16, buffer(10, 2))
        subtree:add(f_d_name, buffer(12, 28))
        pinfo.cols.info = string.format("Reply (Viewer): %s:%d", tostring(buffer(4, 4):ipv4()), buffer(8, 2):le_uint())
    elseif magic == 0x00004848 and len >= 180 then
        subtree:add(f_d_ip, buffer(4, 4))
        subtree:add_le(f_d_flags32, buffer(8, 4))
        subtree:add(f_d_name, buffer(12, 28))
        subtree:add(f_d_mac, buffer(40, 140))
        pinfo.cols.info = string.format("Reply (Extended): %s", tostring(buffer(4, 4):ipv4()))
    end
end

DissectorTable.get("tcp.port"):add(2198, elan_viewer)
DissectorTable.get("udp.port"):add(444, elan_disc)
