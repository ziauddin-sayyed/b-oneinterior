/* Staff draft order list. */
(function () {
    "use strict";

    function esc(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function metadataMap(entries) {
        var map = {};
        (entries || []).forEach(function (entry) { map[entry.key] = entry.value; });
        return map;
    }

    function customerName(order) {
        var address = order.shippingAddress || order.billingAddress;
        return (address && address.companyName) ||
            [address && address.firstName, address && address.lastName].filter(Boolean).join(" ") ||
            [order.user && order.user.firstName, order.user && order.user.lastName].filter(Boolean).join(" ") ||
            (order.user && order.user.email) || "Customer";
    }

    function docInfo(order) {
        if (window.OrderDocument) return window.OrderDocument.resolveDocument(order);
        var meta = metadataMap(order.metadata);
        var status = meta.draft_status || "Quotation";
        var prefix = status === "Invoice" ? "INV" : status === "Proforma Invoice" ? "PIN" : "QOT";
        return { status: status, title: status, number: meta.draft_number || prefix + "-" + order.number };
    }

    function render(orders) {
        var root = document.getElementById("ordersList");
        var empty = document.getElementById("ordersEmpty");
        var loading = document.getElementById("ordersLoading");
        loading.classList.add("hidden");

        if (!orders.length) {
            root.classList.add("hidden");
            empty.classList.remove("hidden");
            return;
        }
        empty.classList.add("hidden");
        root.classList.remove("hidden");

        root.innerHTML = orders.map(function (order) {
            var doc = docInfo(order);
            var meta = metadataMap(order.metadata);
            var date = order.created ? new Date(order.created).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";
            var total = order.total && order.total.gross ? order.total.gross.amount : 0;
            var currency = order.total && order.total.gross ? order.total.gross.currency : "INR";
            var lines = order.lines || [];
            var itemCount = lines.reduce(function (sum, line) { return sum + (Number(line.quantity) || 0); }, 0);
            var money = window.OrderDocument ? window.OrderDocument.formatMoney(total, currency) : currency + " " + total;

            return '<div class="bg-[#111] border border-gold-500/20 rounded-2xl p-4 sm:p-5">' +
                '<div class="flex flex-wrap items-start justify-between gap-3">' +
                '<div class="min-w-0">' +
                '<div class="flex flex-wrap items-center gap-2">' +
                '<span class="text-white font-black">#' + esc(order.number) + '</span>' +
                '<span class="text-[10px] font-black uppercase tracking-widest text-gold-500 border border-gold-500/30 bg-gold-500/10 px-2 py-1 rounded-full">' + esc(doc.status) + '</span>' +
                '<span class="text-[10px] text-gray-500">' + esc(doc.number) + '</span>' +
                '</div>' +
                '<p class="text-sm font-bold text-white mt-2 truncate">' + esc(customerName(order)) + '</p>' +
                '<p class="text-xs text-gray-500 mt-1">' + esc(date) + ' · ' + itemCount + ' item(s)' +
                (meta.payment_status ? ' · ' + esc(meta.payment_status) : '') + '</p>' +
                '</div>' +
                '<div class="text-right"><p class="text-lg font-black text-gold-500">' + esc(money) + '</p>' +
                '<p class="text-[10px] text-gray-500 mt-1">Draft order</p></div>' +
                '</div>' +
                '<div class="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-4">' +
                '<a href="./document/?id=' + encodeURIComponent(order.id) + '" class="text-center border border-gold-500/40 text-gold-500 text-[10px] font-black uppercase tracking-widest px-3 py-2.5 rounded-lg hover:bg-gold-500/10 transition">Open</a>' +
                '<a href="./create/?id=' + encodeURIComponent(order.id) + '" class="text-center border border-white/15 text-gray-200 text-[10px] font-black uppercase tracking-widest px-3 py-2.5 rounded-lg hover:border-gold-500/50 transition">Edit</a>' +
                '<a href="./document/?id=' + encodeURIComponent(order.id) + '&autoprint=1" class="text-center gold-gradient-bg text-black text-[10px] font-black uppercase tracking-widest px-3 py-2.5 rounded-lg hover:opacity-90 transition">Print</a>' +
                '<a href="./document/?id=' + encodeURIComponent(order.id) + '&download=1" class="text-center border border-white/15 text-gray-200 text-[10px] font-black uppercase tracking-widest px-3 py-2.5 rounded-lg hover:border-gold-500/50 transition">PDF</a>' +
                '<a href="./document/?id=' + encodeURIComponent(order.id) + '&share=whatsapp" class="text-center border border-green-500/40 text-green-400 text-[10px] font-black uppercase tracking-widest px-3 py-2.5 rounded-lg hover:bg-green-500/10 transition">WhatsApp</a>' +
                '</div></div>';
        }).join("");
    }

    async function init() {
        var allowed = await window.OrderApi.requireStaff("../../login/");
        if (!allowed) return;

        var channel = null;
        try {
            var slug = window.getSaleorChannel ? window.getSaleorChannel() : "in";
            channel = await window.OrderApi.getChannelBySlug(slug);
            if (channel) {
                document.getElementById("channelBadge").textContent = channel.name || channel.slug;
                document.getElementById("channelBadge").classList.remove("hidden");
            }
        } catch (err) {
            console.warn("Channel load failed", err);
        }

        try {
            var orders = await window.OrderApi.getDraftOrders(channel && channel.id);
            render(orders);
        } catch (err) {
            document.getElementById("ordersLoading").classList.add("hidden");
            document.getElementById("ordersError").classList.remove("hidden");
            document.getElementById("ordersError").querySelector("p").textContent = err.message || "Could not load draft orders.";
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
