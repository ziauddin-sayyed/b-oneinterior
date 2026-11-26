/* A4 quotation / proforma invoice / invoice renderer, print, PDF and WhatsApp share. */
(function () {
    "use strict";

    var SCRIPT_BASE = (function () {
        var script = document.currentScript;
        if (script && script.src) return new URL("../../../", script.src).href;
        return new URL("../../../", window.location.href).href;
    })();

    var DOCUMENT_TYPES = {
        quotation: { title: "Quotation", prefix: "QOT", numberLabel: "Quotation No." },
        "proforma-invoice": { title: "Proforma Invoice", prefix: "PIN", numberLabel: "Proforma Invoice No." },
        invoice: { title: "Invoice", prefix: "INV", numberLabel: "Invoice No." }
    };

    var STATUS_TO_TYPE = {
        "Quotation": "quotation",
        "Proforma Invoice": "proforma-invoice",
        "Invoice": "invoice"
    };

    var BANK = {
        accountHolder: "B ONE",
        accountNumber: "50200054216044",
        ifsc: "HDFC0001333",
        branch: "SANTACRUZ EAST - SANTACRUZ STATION",
        accountType: "Current Account",
        upiId: "7738130131@hdfc",
        pan: "DVEPK4451B",
        msme: "UDYAM-MH-18-0027266"
    };

    var SELLER_GSTIN = "27DVEPK4451B1ZU";
    var WEBSITE = "https://b-oneinterior.com/";

    var cssTextCache = null;

    function esc(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatAmount(value) {
        var n = Number(value);
        return new Intl.NumberFormat("en-IN", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        }).format(Number.isFinite(n) ? n : 0);
    }

    function formatMoney(value, currency) {
        var n = Number(value);
        try {
            return new Intl.NumberFormat("en-IN", {
                style: "currency",
                currency: currency || "INR",
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            }).format(Number.isFinite(n) ? n : 0);
        } catch (e) {
            return (currency || "INR") + " " + formatAmount(n);
        }
    }

    function formatPercent(value) {
        if (!Number.isFinite(value)) return "0";
        return value.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
    }

    function joinLines(parts) {
        return (parts || [])
            .filter(function (part) { return part != null && String(part).trim().length > 0; })
            .map(esc)
            .join("<br/>");
    }

    function formatDate(value) {
        if (!value) return "";
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) return value;
        var date = new Date(value);
        if (isNaN(date.getTime())) return value;
        return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    }

    function toMetadataMap(entries) {
        var map = {};
        (entries || []).forEach(function (entry) {
            if (entry && entry.key != null) map[entry.key] = entry.value == null ? "" : String(entry.value);
        });
        return map;
    }

    function metadataValue(map, keys) {
        for (var i = 0; i < keys.length; i++) {
            var value = map[keys[i]];
            if (value && String(value).trim()) return String(value).trim();
        }
        return "";
    }

    function gstinFromMetadata() {
        var lists = Array.prototype.slice.call(arguments);
        var entries = [];
        lists.forEach(function (list) {
            if (Array.isArray(list)) entries = entries.concat(list);
        });
        entries = entries.filter(function (entry) {
            return entry && typeof entry.key === "string" && String(entry.value || "").trim();
        });

        var keys = ["gst_number", "gstin", "gstin_number", "gst_no", "gst", "tax_id"];
        function normalize(key) {
            return String(key).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        }
        for (var i = 0; i < keys.length; i++) {
            var found = entries.find(function (entry) { return normalize(entry.key) === keys[i]; });
            if (found) return String(found.value).trim();
        }
        var fallback = entries.find(function (entry) { return entry.key.toLowerCase().indexOf("gst") !== -1; });
        return fallback ? String(fallback.value).trim() : "";
    }

    function parseAddonDescription(description) {
        var parsed = { taxRate: null, quantity: null, hsn: null };
        String(description || "").split(/[|;]/).forEach(function (raw) {
            var token = raw.trim();
            if (token.indexOf("estimate-gst:") === 0) parsed.taxRate = token.slice(13) || "NONE";
            else if (token.indexOf("estimate-qty:") === 0) {
                var qty = parseFloat(token.slice(13));
                if (Number.isFinite(qty) && qty > 0) parsed.quantity = qty;
            } else if (token.indexOf("estimate-hsn:") === 0) {
                parsed.hsn = token.slice(13).trim() || null;
            }
        });
        return parsed;
    }

    function parseCustomLines(raw) {
        if (!raw) return [];
        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function taxPercent(key) {
        var rates = { GST_28: 28, GST_18: 18, GST_12: 12, GST_5: 5, NONE: 0 };
        return rates[key] || 0;
    }

    function attributeValue(attributes, name) {
        var target = String(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        var match = (attributes || []).find(function (candidate) {
            return candidate && candidate.attribute &&
                String(candidate.attribute.name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === target;
        });
        return ((match && match.values) || []).map(function (v) { return v && v.name; }).filter(Boolean).join(", ");
    }

    function hsnFromAttributes(variantAttributes, productAttributes) {
        return attributeValue(variantAttributes, "Variant HSN") ||
            attributeValue(productAttributes, "Product HSN");
    }

    function renderAttributeSpecs(attributes) {
        var seen = {};
        var items = [];
        (attributes || []).forEach(function (attribute) {
            var name = attribute && attribute.attribute && attribute.attribute.name;
            if (!name || /hsn/i.test(name) || seen[name]) return;
            var value = ((attribute.values || []).map(function (v) { return v && v.name; }).filter(Boolean)).join(", ");
            if (value) {
                seen[name] = true;
                items.push({ name: name, value: value });
            }
        });
        if (!items.length) return "";
        return '<ul class="ei-specs">' + items.map(function (item) {
            return "<li><strong>" + esc(item.name) + ":</strong> " + esc(item.value) + "</li>";
        }).join("") + "</ul>";
    }

    function asset(path) {
        try {
            return new URL(path, SCRIPT_BASE).href;
        } catch (e) {
            return path;
        }
    }

    function renderAddress(address, extras) {
        if (!address) return joinLines(extras || []);
        var areaLine = [address.city, address.countryArea, address.postalCode ? "- " + address.postalCode : null]
            .filter(Boolean).join(", ");
        return joinLines([
            address.streetAddress1,
            address.streetAddress2,
            areaLine,
            address.country && address.country.country
        ].concat(extras || []));
    }

    function renderCompanyAddress(address) {
        if (!address) return "";
        var areaLine = [address.city, address.countryArea, address.postalCode ? "- " + address.postalCode : null]
            .filter(Boolean).join(", ");
        return joinLines([
            address.streetAddress1,
            address.streetAddress2,
            areaLine,
            address.country && address.country.country
        ]);
    }

    function resolveDocument(metadataMap, orderNumber) {
        var status = metadataValue(metadataMap, ["draft_status"]) || "Quotation";
        if (!DOCUMENT_TYPES[STATUS_TO_TYPE[status]]) status = "Quotation";
        var type = DOCUMENT_TYPES[STATUS_TO_TYPE[status]];
        var manualNumber = metadataValue(metadataMap, ["draft_number"]);
        return {
            status: status,
            type: type,
            number: manualNumber || (type.prefix + "-" + orderNumber),
            title: type.title,
            numberLabel: type.numberLabel
        };
    }

    function normalizeState(value) {
        return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }

    function renderSheet(data) {
        var order = data.order || {};
        var shop = data.shop || {};
        var metadata = toMetadataMap(order.metadata);
        var doc = resolveDocument(metadata, order.number || "");
        var currency = (order.total && order.total.gross && order.total.gross.currency) || "INR";

        var customerAddress = order.shippingAddress || order.billingAddress;
        var customerPerson = [customerAddress && customerAddress.firstName, customerAddress && customerAddress.lastName]
            .filter(Boolean).join(" ");
        var customerName = (customerAddress && customerAddress.companyName) || customerPerson ||
            [order.user && order.user.firstName, order.user && order.user.lastName].filter(Boolean).join(" ") ||
            "Customer";
        var customerGstin = gstinFromMetadata(
            order.user && order.user.metadata,
            order.billingAddress && order.billingAddress.metadata,
            order.shippingAddress && order.shippingAddress.metadata,
            order.metadata
        );
        var customerPhone = (customerAddress && customerAddress.phone) ||
            (order.user && order.user.defaultBillingAddress && order.user.defaultBillingAddress.phone) || "";
        var customerContact = customerAddress && customerAddress.companyName && customerPerson
            ? [customerPerson, customerPhone].filter(Boolean).join(" - ")
            : customerPhone;
        var shipTo = [customerAddress && customerAddress.city, customerAddress && customerAddress.countryArea]
            .filter(Boolean).join(", ") || (customerAddress && customerAddress.streetAddress1) || "";

        var companyAddress = shop.companyAddress || {};
        var sellerName = companyAddress.companyName ||
            [companyAddress.firstName, companyAddress.lastName].filter(Boolean).join(" ") ||
            shop.name || "B ONE INTERIOR";
        var sellerSubtitle = shop.name && shop.name !== sellerName ? shop.name : "Interior Solutions";
        var sellerGstin = gstinFromMetadata(shop.metadata, companyAddress.metadata) || SELLER_GSTIN;
        var invoiceDate = formatDate(metadata.estimate_date || order.created);
        var refNo = metadata.ref_no || ("#" + (order.number || ""));
        var paymentStatus = order.paymentStatusDisplay || metadata.payment_status || "-";

        var shopMeta = toMetadataMap(shop.metadata);
        var shopEmail = metadataValue(shopMeta, ["email", "contact_email", "shop_email", "support_email"]);
        var shopPhone = metadataValue(shopMeta, ["phone", "contact_phone", "shop_phone"]) || companyAddress.phone || "";
        var contactHtml = [
            "<span>⌂ " + esc(WEBSITE) + "</span>",
            shopPhone ? "<span>☎ " + esc(shopPhone) + "</span>" : "",
            shopEmail ? "<span>✉ " + esc(shopEmail) + "</span>" : ""
        ].filter(Boolean).join('<span class="ei-sep"> | </span>');

        var tableRows = [];

        (order.lines || []).forEach(function (line) {
            var itemName = line.productName || (line.variant && line.variant.name) || "Item";
            var subParts = [
                line.variantName && line.variantName !== itemName ? line.variantName : null,
                (line.variant && line.variant.sku) || line.productSku
            ].filter(Boolean);
            var subLine = subParts.length ? '<div class="ei-specs">' + esc(subParts.join(" · ")) + "</div>" : "";
            var specs = renderAttributeSpecs(
                ((line.variant && line.variant.attributes) || []).concat(
                    (line.variant && line.variant.product && line.variant.product.attributes) || []
                )
            );
            var hsn = hsnFromAttributes(
                line.variant && line.variant.attributes,
                line.variant && line.variant.product && line.variant.product.attributes
            );
            var quantity = Number(line.quantity) || 0;
            var net = Number(line.totalPrice && line.totalPrice.net && line.totalPrice.net.amount) || 0;
            var rate = Number(line.unitPrice && line.unitPrice.net && line.unitPrice.net.amount);
            if (!Number.isFinite(rate)) rate = quantity ? net / quantity : 0;

            tableRows.push(
                "<tr>" +
                '<td class="ei-sr">' + (tableRows.length + 1) + "</td>" +
                '<td class="ei-desc"><div class="ei-product-title">' + esc(itemName) + "</div>" + subLine + specs + "</td>" +
                '<td class="ei-hsn">' + esc(hsn || "—") + "</td>" +
                '<td class="ei-unit">NOS</td>' +
                '<td class="ei-qty">' + quantity + "</td>" +
                '<td class="ei-rate">' + formatAmount(rate) + "</td>" +
                '<td class="ei-amt">' + formatAmount(net) + "</td>" +
                "</tr>"
            );
        });

        var addons = order.extraCharges || [];
        addons.forEach(function (addon) {
            var isService = addon.type === "SERVICE";
            var stored = parseAddonDescription(addon.description);
            var quantity = stored.quantity || 1;
            var net = Number(addon.total && addon.total.net && addon.total.net.amount) || 0;
            var rate = quantity > 0 ? net / quantity : net;
            var rateLabel = addon.valueType === "PERCENTAGE"
                ? (Number(addon.value) / quantity) + "% of subtotal"
                : quantity > 1 ? quantity + " × " + formatMoney(rate, currency) : "";
            tableRows.push(
                "<tr>" +
                '<td class="ei-sr">' + (tableRows.length + 1) + "</td>" +
                '<td class="ei-desc"><div class="ei-product-title">' + esc(addon.name) + "</div>" +
                '<ul class="ei-specs">' +
                (rateLabel ? "<li>" + esc(rateLabel) + "</li>" : "") +
                "<li>" + (addon.applyTaxes ? "Taxable" : "No tax") + "</li>" +
                (isService ? "<li>Service</li>" : "") +
                "</ul></td>" +
                '<td class="ei-hsn">' + esc(stored.hsn || "—") + "</td>" +
                '<td class="ei-unit">NOS</td>' +
                '<td class="ei-qty">' + quantity + "</td>" +
                '<td class="ei-rate">' + formatAmount(rate) + "</td>" +
                '<td class="ei-amt">' + formatAmount(net) + "</td>" +
                "</tr>"
            );
        });

        var customLines = parseCustomLines(metadata.estimate_custom_lines);
        var customNet = 0;
        var customTax = 0;
        customLines.forEach(function (line) {
            var quantity = Number(line.quantity) || 0;
            var price = Number(line.price) || 0;
            var amount = quantity * price;
            var tax = amount * taxPercent(line.tax_rate) / 100;
            customNet += amount;
            customTax += tax;
            tableRows.push(
                "<tr>" +
                '<td class="ei-sr">' + (tableRows.length + 1) + "</td>" +
                '<td class="ei-desc"><div class="ei-product-title">' + esc(line.name || "Item") + "</div>" +
                (line.description ? '<div class="ei-specs">' + esc(line.description) + "</div>" : "") + "</td>" +
                '<td class="ei-hsn">—</td>' +
                '<td class="ei-unit">' + esc(line.unit || "NOS") + "</td>" +
                '<td class="ei-qty">' + quantity + "</td>" +
                '<td class="ei-rate">' + formatAmount(price) + "</td>" +
                '<td class="ei-amt">' + formatAmount(amount) + "</td>" +
                "</tr>"
            );
        });

        var shippingNet = Number(order.shippingPrice && order.shippingPrice.net && order.shippingPrice.net.amount) || 0;
        if (shippingNet > 0) {
            tableRows.push(
                "<tr>" +
                '<td class="ei-sr">' + (tableRows.length + 1) + "</td>" +
                '<td class="ei-desc"><div class="ei-product-title">Shipping</div></td>' +
                '<td class="ei-hsn">—</td>' +
                '<td class="ei-unit">NOS</td>' +
                '<td class="ei-qty">1</td>' +
                '<td class="ei-rate">' + formatAmount(shippingNet) + "</td>" +
                '<td class="ei-amt">' + formatAmount(shippingNet) + "</td>" +
                "</tr>"
            );
        }

        var backendNet = Number(order.undiscountedTotal && order.undiscountedTotal.net && order.undiscountedTotal.net.amount) || 0;
        var backendGross = Number(order.undiscountedTotal && order.undiscountedTotal.gross && order.undiscountedTotal.gross.amount) || 0;
        var orderGross = Number(order.total && order.total.gross && order.total.gross.amount) || 0;
        var basicTotal = backendNet + customNet;
        var taxTotal = (backendGross - backendNet) + customTax;
        var discountTotal = Math.max(0, backendGross - orderGross);
        var grandTotal = basicTotal + taxTotal - discountTotal;

        var stateOfSupply = metadata.state_of_supply || "";
        var customerState = (customerAddress && customerAddress.countryArea) || "";
        var isIntraState = !stateOfSupply || !customerState || normalizeState(stateOfSupply) === normalizeState(customerState);
        var effectiveRate = basicTotal > 0 ? (taxTotal / basicTotal) * 100 : 0;
        var cgst = isIntraState ? taxTotal / 2 : 0;
        var sgst = isIntraState ? taxTotal / 2 : 0;
        var igst = isIntraState ? 0 : taxTotal;

        var discountReasons = (order.discounts || []).map(function (discount) {
            return discount.reason || discount.name;
        }).filter(Boolean).join(", ");

        var descriptionHtml = String(metadata.terms_description || "")
            .split(/\r?\n/)
            .map(function (line) { return line.trim(); })
            .filter(Boolean)
            .map(function (line) { return "<p>" + esc(line) + "</p>"; })
            .join("");

        var signatureHtml =
            '<div class="ei-signature">' +
            '<img class="ei-stamp-img" src="' + esc(asset("images/stamp-sign.png")) + '" alt="Authorized signatory" />' +
            '<div class="ei-sign-line"></div>' +
            "<div>Authorized Signatory</div>" +
            "</div>";

        return '' +
            '<div class="ei-sheet">' +
            '<div class="ei-page">' +
            '<header class="ei-top">' +
            '<div class="ei-brand">' +
            '<div class="ei-mark"><img src="' + esc(asset("logo.png")) + '" alt="' + esc(sellerName) + '" /></div>' +
            '<div class="ei-company">' +
            "<h1>" + esc(sellerName) + "</h1>" +
            '<div class="ei-sub">' + esc(sellerSubtitle) + "</div>" +
            "<p>" + renderCompanyAddress(companyAddress) + "</p>" +
            "<p><strong>GST NO.:</strong> " + esc(sellerGstin || "—") + "</p>" +
            (contactHtml ? '<p class="ei-contact-line">' + contactHtml + "</p>" : "") +
            "</div></div>" +
            '<div class="ei-banner">' +
            '<div class="ei-banner-head"><strong>' + esc(doc.title.toUpperCase()) + "</strong>" +
            '<span class="ei-banner-number">' + esc(doc.number) + "</span></div>" +
            '<div class="ei-banner-art" role="img" aria-label="Decorative interior illustration"></div>' +
            "</div></header>" +

            '<section class="ei-parties">' +
            '<div class="ei-party"><div class="ei-label">To / Customer</div>' +
            "<p><strong>" + esc(customerName) + "</strong></p>" +
            "<p>" + renderAddress(customerAddress) + "</p>" +
            (customerContact ? "<p><strong>Contact:</strong> " + esc(customerContact) + "</p>" : "") +
            "<p><strong>GSTIN:</strong> " + esc(customerGstin || "—") + "</p>" +
            "</div>" +
            '<div class="ei-meta-box">' +
            "<p><strong>Date:</strong> " + esc(invoiceDate) + "</p>" +
            "<p><strong>" + esc(doc.status) + " No.:</strong> " + esc(doc.number) + "</p>" +
            (refNo !== "#" + order.number ? "<p><strong>Estimate Ref.:</strong> " + esc(refNo) + "</p>" : "") +
            "<p><strong>Ship To:</strong> " + esc(shipTo || "—") + "</p>" +
            "<p><strong>Our Ref.:</strong> " + esc("#" + (order.number || "")) + "</p>" +
            "<p><strong>Payment:</strong> " + esc(paymentStatus) + "</p>" +
            "</div></section>" +

            '<section aria-label="' + esc(doc.status) + ' line items">' +
            '<table class="ei-items"><thead><tr>' +
            '<th class="ei-sr">Sr No.</th><th class="ei-desc">Description</th><th class="ei-hsn">HSN / SAC<br/>Code</th>' +
            '<th class="ei-unit">Unit</th><th class="ei-qty">Qty.</th><th class="ei-rate">Rate</th><th class="ei-amt">Amt.</th>' +
            "</tr></thead><tbody>" +
            (tableRows.join("") || '<tr><td colspan="7" class="ei-empty">No products, services or charges on this ' + esc(doc.status.toLowerCase()) + "</td></tr>") +
            "</tbody></table></section>" +

            '<section class="ei-lower">' +
            '<div class="ei-bank"><div class="ei-bank-grid"><div>' +
            "<p><strong>Account Holder:</strong> " + esc(BANK.accountHolder) + "</p>" +
            "<p><strong>Account No.:</strong> " + esc(BANK.accountNumber) + "</p>" +
            "<p><strong>IFSC Code:</strong> " + esc(BANK.ifsc) + "</p>" +
            "<p><strong>Branch:</strong> " + esc(BANK.branch) + "</p>" +
            "<p><strong>Account Type:</strong> " + esc(BANK.accountType) + "</p>" +
            "<p><strong>GSTIN:</strong> " + esc(sellerGstin || "—") + "</p>" +
            "<p><strong>PAN No.:</strong> " + esc(BANK.pan) + "</p>" +
            "<p><strong>MSME:</strong> " + esc(BANK.msme) + "</p>" +
            "</div><div>" +
            '<div class="ei-paybox"><img src="' + esc(asset("images/scan-to-pay.png")) + '" alt="Scan to pay" /></div>' +
            '<p style="text-align:center"><strong>UPI ID:</strong> ' + esc(BANK.upiId) + "</p>" +
            "</div></div></div>" +
            '<div class="ei-totals"><table>' +
            "<tr><td>Basic Total</td><td>" + formatAmount(basicTotal) + "</td></tr>" +
            "<tr><td>CGST @ " + formatPercent(effectiveRate / 2) + "%</td><td>" + (cgst ? formatAmount(cgst) : "—") + "</td></tr>" +
            "<tr><td>SGST @ " + formatPercent(effectiveRate / 2) + "%</td><td>" + (sgst ? formatAmount(sgst) : "—") + "</td></tr>" +
            "<tr><td>IGST @ " + formatPercent(effectiveRate) + "%</td><td>" + (igst ? formatAmount(igst) : "—") + "</td></tr>" +
            "<tr><td>Round Off</td><td>" + (discountTotal ? "-" + formatAmount(discountTotal) : "—") + "</td></tr>" +
            '<tr class="ei-grand"><td>GRAND TOTAL</td><td>' + formatMoney(grandTotal, currency) + "</td></tr>" +
            "</table>" +
            (discountReasons ? '<p class="ei-discount-note"><strong>Discount:</strong> ' + esc(discountReasons) + "</p>" : "") +
            "</div></section>" +

            (descriptionHtml
                ? '<section class="ei-bottom"><div class="ei-description"><div class="ei-label">Description</div>' + descriptionHtml + "</div>" + signatureHtml + "</section>"
                : '<footer class="ei-foot">' + signatureHtml + "</footer>") +
            "</div></div>";
    }

    function docMeta(data) {
        var order = data.order || {};
        var metadata = toMetadataMap(order.metadata);
        return resolveDocument(metadata, order.number || "");
    }

    function pdfFilename(data) {
        var doc = docMeta(data);
        var slug = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        return slug + "-" + (data.order && data.order.number ? data.order.number : "order") + ".pdf";
    }

    async function getCssText() {
        if (cssTextCache) return cssTextCache;
        var res = await fetch(asset("assets/css/orders.css"), { cache: "no-store" });
        cssTextCache = await res.text();
        return cssTextCache;
    }

    async function printDocument(data) {
        var doc = docMeta(data);
        var win = window.open("", "_blank", "width=980,height=1024");
        if (!win) throw new Error("Allow pop-ups for this site to print the document.");

        win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Preparing…</title></head><body style="font-family:Arial;padding:24px;color:#555">Preparing document…</body></html>');
        win.document.close();

        var css = "";
        try { css = await getCssText(); } catch (e) { css = ""; }

        win.document.open();
        win.document.write(
            '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
            "<title>" + esc(doc.title) + " #" + esc(data.order && data.order.number) + "</title>" +
            "<style>" + css + "</style></head><body>" +
            '<div class="ei-toolbar"><button class="ei-primary" onclick="window.print()">🖨 Print ' + esc(doc.title) + "</button>" +
            '<button onclick="window.close()">Close</button></div>' +
            renderSheet(data) +
            "</body></html>"
        );
        win.document.close();
        win.focus();
        win.setTimeout(function () { win.print(); }, 350);
        return "printed";
    }

    async function generatePdfBlob(data) {
        if (!window.html2pdf) throw new Error("PDF library is not loaded.");
        var style = document.createElement("style");
        style.textContent = ".ei-sheet{width:204mm !important;min-height:0 !important;box-shadow:none !important;margin:0 !important}";
        var host = document.createElement("div");
        host.style.cssText = "position:fixed;left:-10000px;top:0;width:204mm;background:#fff;";
        host.innerHTML = renderSheet(data);
        document.head.appendChild(style);
        document.body.appendChild(host);

        try {
            var sheet = host.firstElementChild;
            var blob = await window.html2pdf().set({
                margin: [3, 3, 3, 3],
                image: { type: "jpeg", quality: 0.98 },
                html2canvas: { scale: 2, useCORS: true },
                jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
            }).from(sheet).outputPdf("blob");
            return { blob: blob, filename: pdfFilename(data), data: data };
        } finally {
            host.remove();
            style.remove();
        }
    }

    async function downloadPdf(data) {
        var result = await generatePdfBlob(data);
        var url = URL.createObjectURL(result.blob);
        var link = document.createElement("a");
        link.href = url;
        link.download = result.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        return "downloaded";
    }

    function customerName(data) {
        var order = data.order || {};
        var address = order.shippingAddress || order.billingAddress;
        return (address && address.companyName) ||
            [address && address.firstName, address && address.lastName].filter(Boolean).join(" ") ||
            [order.user && order.user.firstName, order.user && order.user.lastName].filter(Boolean).join(" ") ||
            "Customer";
    }

    function customerPhone(data) {
        var order = data.order || {};
        var address = order.shippingAddress || order.billingAddress;
        return (address && address.phone) ||
            (order.user && order.user.defaultBillingAddress && order.user.defaultBillingAddress.phone) || "";
    }

    function whatsappMessage(data) {
        var doc = docMeta(data);
        var order = data.order || {};
        var grand = Number(order.total && order.total.gross && order.total.gross.amount) || 0;
        var currency = (order.total && order.total.gross && order.total.gross.currency) || "INR";
        return "Dear " + customerName(data) + ",\n\n" +
            "Please find our " + doc.title + " " + doc.number +
            " for " + formatMoney(grand, currency) + ".\n\n" +
            "The PDF copy is attached. Please let us know if you have any questions.\n\n" +
            "Best regards,\nB ONE INTERIOR\n" + WEBSITE;
    }

    function normalizeWhatsAppPhone(phone) {
        var digits = String(phone || "").replace(/\D/g, "");
        if (!digits) return "";
        if (digits.length === 10) return "91" + digits;
        if (digits.length === 11 && digits.charAt(0) === "0") return "91" + digits.slice(1);
        if (digits.length === 12 && digits.indexOf("91") === 0) return digits;
        return digits;
    }

    function canSharePdfFile() {
        try {
            var probe = new File([new Blob(["probe"])], "probe.pdf", { type: "application/pdf" });
            return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [probe] }));
        } catch (e) {
            return false;
        }
    }

    async function shareWhatsApp(data, phone) {
        var number = normalizeWhatsAppPhone(phone);
        if (!number) throw new Error("No WhatsApp number for this customer. Add a phone number first.");

        var nativeShare = canSharePdfFile();
        var waWindow = nativeShare ? null : window.open("about:blank", "_blank");

        var result;
        try {
            result = await generatePdfBlob(data);
        } catch (err) {
            if (waWindow && !waWindow.closed) waWindow.close();
            throw err;
        }

        var doc = docMeta(data);
        var message = whatsappMessage(data);

        if (nativeShare) {
            var file = new File([result.blob], result.filename, { type: "application/pdf" });
            try {
                await navigator.share({
                    files: [file],
                    title: doc.title + " " + doc.number,
                    text: message
                });
                return "shared";
            } catch (shareError) {
                if (shareError && shareError.name === "AbortError") throw shareError;
                /* Fall through to the download + wa.me flow. */
            }
        }

        var url = URL.createObjectURL(result.blob);
        var link = document.createElement("a");
        link.href = url;
        link.download = result.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);

        var waUrl = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
        if (waWindow && !waWindow.closed) {
            waWindow.location.href = waUrl;
        } else {
            window.open(waUrl, "_blank", "noopener");
        }
        return "downloaded";
    }

    window.OrderDocument = {
        renderSheet: renderSheet,
        print: printDocument,
        downloadPdf: downloadPdf,
        shareWhatsApp: shareWhatsApp,
        whatsappMessage: whatsappMessage,
        customerPhone: customerPhone,
        normalizeWhatsAppPhone: normalizeWhatsAppPhone,
        resolveDocument: function (order) {
            return resolveDocument(toMetadataMap(order && order.metadata), (order && order.number) || "");
        },
        formatMoney: formatMoney,
        formatAmount: formatAmount,
        formatDate: formatDate,
        asset: asset
    };
})();
