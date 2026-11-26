/* Staff order builder — creates/edits Saleor draft orders and prints documents. */
(function () {
    "use strict";

    var INDIAN_STATES = [
        "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar",
        "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa",
        "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka",
        "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya",
        "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim",
        "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal"
    ];

    var TAX_RATES = [
        { key: "GST_28", label: "GST 28%", percent: 28 },
        { key: "GST_18", label: "GST 18%", percent: 18 },
        { key: "GST_12", label: "GST 12%", percent: 12 },
        { key: "GST_5", label: "GST 5%", percent: 5 },
        { key: "NONE", label: "No GST", percent: 0 }
    ];

    var UNITS = ["Nos", "Ls", "Sqft", "Sqm", "Rft", "NONE"];
    var CHARGE_TYPES = [
        { value: "HANDLING", label: "Handling" },
        { value: "LABOUR", label: "Labour" },
        { value: "PACKAGING", label: "Packaging" },
        { value: "OTHER", label: "Other" }
    ];
    var DOC_TYPES = {
        quotation: { status: "Quotation", prefix: "QOT" },
        "proforma-invoice": { status: "Proforma Invoice", prefix: "PIN" },
        invoice: { status: "Invoice", prefix: "INV" }
    };
    var STATUS_TO_DOC = { "Quotation": "quotation", "Proforma Invoice": "proforma-invoice", "Invoice": "invoice" };

    var state = {
        orderId: null,
        orderNumber: null,
        channel: null,
        channelSlug: "in",
        taxClasses: [],
        customer: null,
        address: blankAddress(),
        header: {
            docType: "quotation",
            number: "",
            date: todayDDMMYYYY(),
            refNo: "EST-00001",
            stateOfSupply: "Maharashtra",
            paymentStatus: "Pending"
        },
        lines: [blankLine()],
        services: [],
        charges: [],
        description: "",
        roundOff: false,
        roundDelta: "",
        originalLines: [],
        originalAddons: [],
        originalDiscounts: [],
        documentData: null,
        saving: false
    };

    var productResultsData = [];
    var customerResultsData = [];
    var searchTimer = null;
    var customerTimer = null;

    function $(id) { return document.getElementById(id); }
    function esc(value) {
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }
    function uid(prefix) {
        return (prefix || "row") + "-" + Math.random().toString(36).slice(2, 9) + "-" + Date.now();
    }
    function todayDDMMYYYY() {
        var d = new Date();
        return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear();
    }
    function blankAddress() {
        return {
            firstName: "", lastName: "", companyName: "", streetAddress1: "", streetAddress2: "",
            city: "", postalCode: "", countryArea: "Maharashtra", phone: "", country: "IN"
        };
    }
    function blankLine() {
        return {
            key: uid("line"), product: null, name: "", description: "", qty: "1", unit: "Nos",
            price: "", taxRate: "NONE"
        };
    }
    function blankAddon(isService) {
        return {
            key: uid(isService ? "service" : "charge"), name: "", type: isService ? "SERVICE" : "OTHER",
            valueType: "FIXED", value: "", quantity: "1", hsn: "", taxRate: "NONE", applyDiscounts: false
        };
    }
    function taxPercent(key) {
        var found = TAX_RATES.find(function (rate) { return rate.key === key; });
        return found ? found.percent : 0;
    }
    function taxRateKeyFromPercent(percent) {
        var n = Number(percent);
        if (!Number.isFinite(n) || n <= 0) return "NONE";
        var found = TAX_RATES.find(function (rate) { return Math.abs(rate.percent - n) < 0.001; });
        return found ? found.key : "NONE";
    }
    function taxRateKeyFromClassName(name) {
        var normalized = String(name || "").toLowerCase();
        if (!normalized) return "NONE";
        var found = TAX_RATES.find(function (rate) {
            return rate.percent > 0 && (
                normalized.indexOf(String(rate.percent)) !== -1 ||
                normalized.indexOf("gst@" + rate.percent) !== -1
            );
        });
        return found ? found.key : "NONE";
    }
    function taxClassForRate(key) {
        var percent = taxPercent(key);
        if (!percent) return null;
        return state.taxClasses.find(function (taxClass) {
            var name = String(taxClass.name || "").toLowerCase();
            return name.indexOf("gst@" + percent) !== -1 ||
                name.indexOf("gst " + percent) !== -1 ||
                name.indexOf(percent + "%") !== -1 ||
                new RegExp("(^|[^0-9])" + percent + "([^0-9]|$)").test(name);
        }) || null;
    }
    function metadataMap(entries) {
        var map = {};
        (entries || []).forEach(function (entry) { map[entry.key] = entry.value; });
        return map;
    }
    function gstinFromMetadata() {
        var lists = Array.prototype.slice.call(arguments);
        var entries = [];
        lists.forEach(function (list) { if (Array.isArray(list)) entries = entries.concat(list); });
        entries = entries.filter(function (e) { return e && typeof e.key === "string" && String(e.value || "").trim(); });
        var keys = ["gst_number", "gstin", "gstin_number", "gst_no", "gst", "tax_id"];
        function norm(k) { return String(k).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""); }
        for (var i = 0; i < keys.length; i++) {
            var found = entries.find(function (e) { return norm(e.key) === keys[i]; });
            if (found) return String(found.value).trim();
        }
        var fallback = entries.find(function (e) { return e.key.toLowerCase().indexOf("gst") !== -1; });
        return fallback ? String(fallback.value).trim() : "";
    }
    function addressFromNode(address) {
        var a = blankAddress();
        if (!address) return a;
        a.firstName = address.firstName || "";
        a.lastName = address.lastName || "";
        a.companyName = address.companyName || "";
        a.streetAddress1 = address.streetAddress1 || "";
        a.streetAddress2 = address.streetAddress2 || "";
        a.city = address.city || "";
        a.postalCode = address.postalCode || "";
        a.countryArea = address.countryArea || "";
        a.phone = address.phone || "";
        a.country = (address.country && address.country.code) || "IN";
        return a;
    }
    function addressInput() {
        var source = state.address;
        var out = {};
        ["firstName", "lastName", "companyName", "streetAddress1", "streetAddress2", "city", "postalCode", "countryArea", "phone", "country"]
            .forEach(function (key) {
                var value = String(source[key] || "").trim();
                if (value) out[key] = value;
            });
        if (!out.country) out.country = "IN";
        return out;
    }
    function hasAddress(input) {
        return !!(input.streetAddress1 || input.city || input.postalCode);
    }

    function fillStates(select) {
        if (!select) return;
        select.innerHTML = INDIAN_STATES.map(function (s) {
            return '<option value="' + esc(s) + '">' + esc(s) + '</option>';
        }).join("");
    }
    function initSelects() {
        fillStates($("addrState"));
        fillStates($("stateOfSupply"));
        fillStates($("newCustState"));
        $("stateOfSupply").value = state.header.stateOfSupply;
        $("addrState").value = state.address.countryArea || "Maharashtra";
        $("newCustState").value = "Maharashtra";
    }

    function renderCustomer() {
        var selected = $("selectedCustomer");
        if (state.customer) {
            selected.classList.remove("hidden");
            $("customerName").textContent = state.customer.name || "Customer";
            var meta = [state.customer.phone, state.customer.email].filter(Boolean).join(" · ");
            $("customerMeta").textContent = meta || "No phone/email";
        } else {
            selected.classList.add("hidden");
        }

        $("addrFirstName").value = state.address.firstName || "";
        $("addrLastName").value = state.address.lastName || "";
        $("addrCompany").value = state.address.companyName || "";
        $("addrStreet1").value = state.address.streetAddress1 || "";
        $("addrStreet2").value = state.address.streetAddress2 || "";
        $("addrCity").value = state.address.city || "";
        $("addrPostal").value = state.address.postalCode || "";
        $("addrPhone").value = state.address.phone || "";
        $("addrState").value = state.address.countryArea || "Maharashtra";
        $("customerGstin").value = (state.customer && state.customer.gstin) || "";
        $("customerEmail").value = (state.customer && state.customer.email) || "";
    }

    function taxOptions(selected) {
        return TAX_RATES.map(function (rate) {
            return '<option value="' + rate.key + '"' + (rate.key === selected ? " selected" : "") + ">" + esc(rate.label) + "</option>";
        }).join("");
    }
    function unitOptions(selected) {
        return UNITS.map(function (unit) {
            return '<option value="' + unit + '"' + (unit === selected ? " selected" : "") + ">" + unit + "</option>";
        }).join("");
    }

    function renderLines() {
        var body = $("linesBody");
        if (!state.lines.length) state.lines = [blankLine()];
        body.innerHTML = state.lines.map(function (line) {
            var desc;
            if (line.product) {
                desc = '<div class="min-w-0">' +
                    '<p class="text-sm font-bold text-white truncate">' + esc(line.product.productName) + '</p>' +
                    '<p class="line-product-meta">' + esc([line.product.variantName, line.product.sku].filter(Boolean).join(" · ")) + '</p>' +
                    '</div>';
            } else {
                desc = '<div class="space-y-1">' +
                    '<input data-key="' + line.key + '" data-field="name" class="field" placeholder="Item name" value="' + esc(line.name) + '">' +
                    '<input data-key="' + line.key + '" data-field="description" class="field" placeholder="Description (optional)" value="' + esc(line.description) + '">' +
                    '</div>';
            }
            return '<div class="row-grid bg-black/30 border border-white/10 rounded-xl p-3" data-row="' + line.key + '">' +
                '<div class="desc-cell">' + desc + '</div>' +
                '<div><input data-key="' + line.key + '" data-field="qty" class="field" inputmode="decimal" value="' + esc(line.qty) + '"></div>' +
                '<div><select data-key="' + line.key + '" data-field="unit" class="field">' + unitOptions(line.unit) + '</select></div>' +
                '<div><input data-key="' + line.key + '" data-field="price" class="field" inputmode="decimal" value="' + esc(line.price) + '" placeholder="0.00"></div>' +
                '<div><select data-key="' + line.key + '" data-field="taxRate" class="field">' + taxOptions(line.taxRate) + '</select></div>' +
                '<div class="text-right pt-2"><span class="text-sm font-bold text-white" data-amount="' + line.key + '">' + formatAmount(lineAmount(line)) + '</span></div>' +
                '<div class="remove-cell"><button type="button" data-remove-line="' + line.key + '" class="w-9 h-9 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 transition" title="Remove">×</button></div>' +
                '</div>';
        }).join("");
    }

    function renderAddons(kind) {
        var body = $(kind === "service" ? "servicesBody" : "chargesBody");
        var rows = kind === "service" ? state.services : state.charges;
        if (!rows.length) {
            body.innerHTML = '<p class="text-xs text-gray-500">No ' + kind + 's added.</p>';
            return;
        }
        body.innerHTML = rows.map(function (row) {
            return '<div class="bg-black/30 border border-white/10 rounded-xl p-3 space-y-2" data-addon="' + row.key + '">' +
                '<div class="flex gap-2">' +
                '<input data-addon-key="' + row.key + '" data-addon-field="name" class="field" placeholder="' + (kind === "service" ? "Service name" : "Charge name") + '" value="' + esc(row.name) + '">' +
                '<button type="button" data-remove-addon="' + row.key + '" class="w-9 h-9 flex-shrink-0 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 transition" title="Remove">×</button>' +
                '</div>' +
                (kind === "charge" ? '<select data-addon-key="' + row.key + '" data-addon-field="type" class="field">' +
                    CHARGE_TYPES.map(function (type) {
                        return '<option value="' + type.value + '"' + (row.type === type.value ? " selected" : "") + ">" + type.label + "</option>";
                    }).join("") + '</select>' : '') +
                '<div class="grid grid-cols-2 gap-2">' +
                '<select data-addon-key="' + row.key + '" data-addon-field="valueType" class="field">' +
                '<option value="FIXED"' + (row.valueType === "FIXED" ? " selected" : "") + '>Fixed ₹</option>' +
                '<option value="PERCENTAGE"' + (row.valueType === "PERCENTAGE" ? " selected" : "") + '>% of subtotal</option>' +
                '</select>' +
                '<input data-addon-key="' + row.key + '" data-addon-field="value" class="field" inputmode="decimal" placeholder="Value" value="' + esc(row.value) + '">' +
                '</div>' +
                '<div class="grid grid-cols-3 gap-2">' +
                '<input data-addon-key="' + row.key + '" data-addon-field="quantity" class="field" inputmode="decimal" placeholder="Qty" value="' + esc(row.quantity) + '">' +
                '<input data-addon-key="' + row.key + '" data-addon-field="hsn" class="field" placeholder="HSN/SAC" value="' + esc(row.hsn) + '">' +
                '<select data-addon-key="' + row.key + '" data-addon-field="taxRate" class="field">' + taxOptions(row.taxRate) + '</select>' +
                '</div>' +
                '<label class="inline-flex items-center gap-2 text-[11px] text-gray-400"><input type="checkbox" data-addon-key="' + row.key + '" data-addon-field="applyDiscounts" class="accent-[#D4AF37]"' + (row.applyDiscounts ? " checked" : "") + '> Allow order discounts</label>' +
                '<p class="text-[11px] text-gray-500" data-addon-amount="' + row.key + '"></p>' +
                '</div>';
        }).join("");
        updateAddonAmounts();
    }

    function lineAmount(line) {
        var qty = parseFloat(line.qty) || 0;
        var price = parseFloat(line.price) || 0;
        return qty * price;
    }
    function addonAmounts(row, productSubtotal) {
        var value = parseFloat(row.value) || 0;
        var qty = parseFloat(row.quantity) || 1;
        var unitNet = row.valueType === "PERCENTAGE" ? Math.max(0, productSubtotal) * value / 100 : Math.max(0, value);
        var net = unitNet * qty;
        var tax = net * taxPercent(row.taxRate) / 100;
        return { net: net, tax: tax, gross: net + tax };
    }
    function computeTotals() {
        var subtotal = 0;
        var productSubtotal = 0;
        var productTax = 0;
        state.lines.forEach(function (line) {
            var isEmpty = !line.product && !String(line.name || "").trim() && !(parseFloat(line.price) || 0);
            if (isEmpty) return;
            var amount = lineAmount(line);
            subtotal += amount;
            if (line.product) productSubtotal += amount;
            productTax += amount * taxPercent(line.taxRate) / 100;
        });

        var chargeAmounts = state.charges.filter(function (row) {
            return String(row.name || "").trim() || (parseFloat(row.value) || 0);
        }).map(function (row) { return addonAmounts(row, productSubtotal); });
        var serviceAmounts = state.services.filter(function (row) {
            return String(row.name || "").trim() || (parseFloat(row.value) || 0);
        }).map(function (row) { return addonAmounts(row, productSubtotal); });

        var chargesNet = chargeAmounts.reduce(function (sum, row) { return sum + row.net; }, 0);
        var chargesTax = chargeAmounts.reduce(function (sum, row) { return sum + row.tax; }, 0);
        var servicesNet = serviceAmounts.reduce(function (sum, row) { return sum + row.net; }, 0);
        var servicesTax = serviceAmounts.reduce(function (sum, row) { return sum + row.tax; }, 0);
        var totalTax = productTax + chargesTax + servicesTax;
        var grandTotal = subtotal + productTax + chargesNet + chargesTax + servicesNet + servicesTax;

        var manual = String(state.roundDelta || "").trim();
        var roundDelta = manual !== "" && Number.isFinite(parseFloat(manual))
            ? parseFloat(manual)
            : state.roundOff ? grandTotal - Math.floor(grandTotal) : 0;

        return {
            subtotal: subtotal,
            productSubtotal: productSubtotal,
            productTax: productTax,
            chargesNet: chargesNet,
            chargesTax: chargesTax,
            servicesNet: servicesNet,
            servicesTax: servicesTax,
            totalTax: totalTax,
            grandTotal: grandTotal,
            roundDelta: roundDelta > 0 ? roundDelta : 0,
            roundedTotal: grandTotal - (roundDelta > 0 ? roundDelta : 0)
        };
    }

    function formatAmount(value) {
        return window.OrderDocument ? window.OrderDocument.formatAmount(value) : Number(value || 0).toFixed(2);
    }
    function formatMoney(value) {
        return window.OrderDocument ? window.OrderDocument.formatMoney(value, "INR") : "₹" + formatAmount(value);
    }

    function renderTotals() {
        var totals = computeTotals();
        $("totalsBox").innerHTML =
            '<div class="flex justify-between text-gray-400"><span>Subtotal</span><span>' + formatAmount(totals.subtotal) + '</span></div>' +
            '<div class="flex justify-between text-gray-400"><span>Tax</span><span>' + formatAmount(totals.totalTax) + '</span></div>' +
            (totals.chargesNet ? '<div class="flex justify-between text-gray-400"><span>Extra charges</span><span>' + formatAmount(totals.chargesNet) + '</span></div>' : '') +
            (totals.servicesNet ? '<div class="flex justify-between text-gray-400"><span>Services</span><span>' + formatAmount(totals.servicesNet) + '</span></div>' : '') +
            '<div class="flex justify-between text-gray-400"><span>Round off</span><span>' + (totals.roundDelta ? "-" + formatAmount(totals.roundDelta) : "—") + '</span></div>' +
            '<div class="flex justify-between items-center border-t border-white/10 pt-3 mt-2"><span class="text-xs font-black uppercase tracking-widest text-gray-400">Grand total</span><span class="text-xl font-black text-gold-500">' + formatMoney(totals.roundedTotal) + '</span></div>';
        updateLineAmounts();
        updateAddonAmounts();
    }
    function updateLineAmounts() {
        state.lines.forEach(function (line) {
            var el = document.querySelector('[data-amount="' + line.key + '"]');
            if (el) el.textContent = formatAmount(lineAmount(line));
        });
    }
    function updateAddonAmounts() {
        var totals = computeTotals();
        state.services.concat(state.charges).forEach(function (row) {
            var el = document.querySelector('[data-addon-amount="' + row.key + '"]');
            if (!el) return;
            var amounts = addonAmounts(row, totals.productSubtotal);
            el.textContent = "Amount: " + formatMoney(amounts.net) + (amounts.tax ? " + tax " + formatMoney(amounts.tax) : "");
        });
    }
    function renderAll() {
        renderCustomer();
        renderLines();
        renderAddons("service");
        renderAddons("charge");
        renderTotals();
    }

    function setStatus(message, isError) {
        var el = $("saveStatus");
        el.textContent = message || "";
        el.className = "text-xs " + (isError ? "text-red-400" : "text-gray-400");
    }

    /* ---------- Customer search ---------- */
    function renderCustomerResults(customers) {
        customerResultsData = customers;
        var box = $("customerResults");
        if (!customers.length) {
            box.innerHTML = '<p class="text-xs text-gray-500 p-2">No customers found.</p>';
            box.classList.remove("hidden");
            return;
        }
        box.innerHTML = customers.map(function (customer, index) {
            var address = customer.defaultBillingAddress || {};
            var name = [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.email || "Customer";
            var meta = [address.phone, customer.email, address.city].filter(Boolean).join(" · ");
            return '<button type="button" class="search-result" data-customer-index="' + index + '">' +
                '<span class="block text-sm font-bold text-white">' + esc(name) + '</span>' +
                '<span class="block text-[11px] text-gray-400 mt-0.5">' + esc(meta) + '</span>' +
                '</button>';
        }).join("");
        box.classList.remove("hidden");
    }

    function selectCustomer(customer) {
        var address = customer.defaultBillingAddress || {};
        state.customer = {
            id: customer.id,
            name: [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.email || "Customer",
            phone: address.phone || "",
            email: customer.email || "",
            gstin: gstinFromMetadata(customer.metadata, address.metadata)
        };
        state.address = addressFromNode(address);
        if (!state.address.firstName) state.address.firstName = customer.firstName || "";
        if (!state.address.lastName) state.address.lastName = customer.lastName || "";
        if (!state.address.phone) state.address.phone = state.customer.phone;
        $("customerResults").classList.add("hidden");
        $("customerSearch").value = state.customer.name;
        renderCustomer();
    }

    function clearCustomer() {
        state.customer = null;
        state.address = blankAddress();
        $("customerSearch").value = "";
        renderCustomer();
    }

    function wireCustomerSearch() {
        $("customerSearch").addEventListener("input", function () {
            var query = this.value.trim();
            clearTimeout(customerTimer);
            if (query.length < 2) {
                $("customerResults").classList.add("hidden");
                return;
            }
            customerTimer = setTimeout(async function () {
                try {
                    var customers = await window.OrderApi.searchCustomers(query, 20);
                    renderCustomerResults(customers);
                } catch (err) {
                    console.warn(err);
                }
            }, 280);
        });

        $("customerResults").addEventListener("click", function (event) {
            var button = event.target.closest("[data-customer-index]");
            if (!button) return;
            var customer = customerResultsData[Number(button.getAttribute("data-customer-index"))];
            if (customer) selectCustomer(customer);
        });

        $("clearCustomerBtn").addEventListener("click", clearCustomer);
        document.addEventListener("click", function (event) {
            if (!event.target.closest("#customerSearch") && !event.target.closest("#customerResults")) {
                $("customerResults").classList.add("hidden");
            }
        });
    }

    /* ---------- New customer ---------- */
    function openCustomerModal() {
        ["newCustName", "newCustPhone", "newCustEmail", "newCustGst", "newCustStreet", "newCustCity", "newCustPostal"].forEach(function (id) {
            $(id).value = "";
        });
        $("newCustState").value = "Maharashtra";
        $("newCustStatus").classList.add("hidden");
        $("customerModal").classList.remove("hidden");
        $("customerModal").classList.add("flex");
    }
    function closeCustomerModal() {
        $("customerModal").classList.add("hidden");
        $("customerModal").classList.remove("flex");
    }
    async function createCustomer() {
        var name = $("newCustName").value.trim();
        if (!name) {
            $("newCustStatus").textContent = "Customer name is required.";
            $("newCustStatus").classList.remove("hidden");
            return;
        }
        var phone = $("newCustPhone").value.trim();
        var email = $("newCustEmail").value.trim();
        var gst = $("newCustGst").value.trim();
        var street = $("newCustStreet").value.trim();
        var city = $("newCustCity").value.trim();
        var stateName = $("newCustState").value;
        var postal = $("newCustPostal").value.trim();
        var parts = name.split(/\s+/);
        var firstName = parts.shift() || name;
        var lastName = parts.join(" ");
        var phoneDigits = phone.replace(/\D/g, "");
        var finalEmail = email || (phoneDigits ? phoneDigits + "@b-oneinterior.in" : "customer-" + Date.now() + "@b-oneinterior.in");

        var input = {
            firstName: firstName,
            lastName: lastName,
            email: finalEmail
        };
        if (gst) input.metadata = [{ key: "GST_number", value: gst }];
        if (phone || street || city || postal) {
            input.defaultBillingAddress = {
                firstName: firstName,
                lastName: lastName,
                phone: phone || undefined,
                streetAddress1: street || undefined,
                city: city || undefined,
                countryArea: stateName || undefined,
                postalCode: postal || undefined,
                country: "IN"
            };
        }

        $("createCustomerBtn").disabled = true;
        try {
            var result = await window.OrderApi.createCustomer(input);
            var payload = result.customerCreate || {};
            if (payload.errors && payload.errors.length) {
                throw new Error(payload.errors.map(function (e) { return e.message; }).join(" | "));
            }
            var user = payload.user;
            if (!user || !user.id) throw new Error("Customer was created but could not be loaded.");
            state.customer = {
                id: user.id,
                name: [user.firstName, user.lastName].filter(Boolean).join(" ") || name,
                phone: phone,
                email: user.email || finalEmail,
                gstin: gst
            };
            state.address = {
                firstName: firstName, lastName: lastName, companyName: "", streetAddress1: street,
                streetAddress2: "", city: city, postalCode: postal, countryArea: stateName,
                phone: phone, country: "IN"
            };
            $("customerSearch").value = state.customer.name;
            closeCustomerModal();
            renderCustomer();
        } catch (err) {
            $("newCustStatus").textContent = err.message || "Could not create customer.";
            $("newCustStatus").classList.remove("hidden");
        } finally {
            $("createCustomerBtn").disabled = false;
        }
    }

    /* ---------- Product picker ---------- */
    function openProductModal() {
        $("productSearch").value = "";
        $("productResults").innerHTML = '<p class="text-sm text-gray-500">Type at least 2 characters to search.</p>';
        $("productModal").classList.remove("hidden");
        $("productModal").classList.add("flex");
        setTimeout(function () { $("productSearch").focus(); }, 30);
    }
    function closeProductModal() {
        $("productModal").classList.add("hidden");
        $("productModal").classList.remove("flex");
    }
    function variantChoice(product, variant) {
        var listing = (variant.channelListings || []).find(function (candidate) {
            return candidate.channel && candidate.channel.slug === state.channelSlug;
        }) || (variant.channelListings || [])[0];
        var taxName = (product.taxClass && product.taxClass.name) ||
            (product.productType && product.productType.taxClass && product.productType.taxClass.name) || "";
        return {
            productId: product.id,
            productName: product.name,
            variantId: variant.id,
            variantName: variant.name,
            sku: variant.sku,
            categoryName: product.category && product.category.name,
            hsn: hsnFromAttributes(variant.attributes, product.attributes),
            price: listing && listing.price ? listing.price.amount : null,
            currency: listing && listing.price ? listing.price.currency : "INR",
            taxRateKey: taxRateKeyFromClassName(taxName),
            thumbnailUrl: product.thumbnail && product.thumbnail.url
        };
    }
    function hsnFromAttributes(variantAttributes, productAttributes) {
        return attributeValue(variantAttributes, "Variant HSN") || attributeValue(productAttributes, "Product HSN");
    }
    function attributeValue(attributes, name) {
        var target = String(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        var match = (attributes || []).find(function (candidate) {
            return candidate && candidate.attribute &&
                String(candidate.attribute.name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === target;
        });
        return ((match && match.values) || []).map(function (v) { return v && v.name; }).filter(Boolean).join(", ");
    }
    function renderProductResults(products) {
        productResultsData = products;
        var box = $("productResults");
        if (!products.length) {
            box.innerHTML = '<p class="text-sm text-gray-500">No products found.</p>';
            return;
        }
        box.innerHTML = products.map(function (product, pIndex) {
            var variants = product.variants || [];
            var variantHtml = variants.map(function (variant, vIndex) {
                var choice = variantChoice(product, variant);
                var price = choice.price == null ? "—" : formatMoney(choice.price);
                return '<button type="button" class="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-white/10 bg-black/30 hover:border-gold-500/50 text-left" data-product-index="' + pIndex + '" data-variant-index="' + vIndex + '">' +
                    '<span class="min-w-0"><span class="block text-xs font-bold text-white truncate">' + esc(variant.name || "Default") + '</span>' +
                    '<span class="block text-[10px] text-gray-500">' + esc(variant.sku || "") + '</span></span>' +
                    '<span class="text-xs font-bold text-gold-500 whitespace-nowrap">' + esc(price) + '</span>' +
                    '</button>';
            }).join("");
            return '<div class="border border-white/10 rounded-xl p-3">' +
                '<div class="flex items-center gap-3 mb-2">' +
                (product.thumbnail && product.thumbnail.url ? '<img src="' + esc(product.thumbnail.url) + '" alt="" class="w-10 h-10 rounded-lg object-cover border border-white/10">' : '') +
                '<div class="min-w-0"><p class="text-sm font-bold text-white truncate">' + esc(product.name) + '</p>' +
                '<p class="text-[10px] text-gray-500">' + esc(product.category && product.category.name || "") + '</p></div>' +
                '</div>' +
                '<div class="space-y-1">' + (variantHtml || '<p class="text-xs text-gray-500">No variants</p>') + '</div>' +
                '</div>';
        }).join("");
    }
    function selectVariant(pIndex, vIndex) {
        var product = productResultsData[pIndex];
        var variant = product && product.variants && product.variants[vIndex];
        if (!product || !variant) return;
        var choice = variantChoice(product, variant);
        var line = blankLine();
        line.product = choice;
        line.name = choice.productName;
        line.description = [choice.categoryName, choice.sku].filter(Boolean).join(" · ");
        line.price = choice.price == null ? "" : String(choice.price);
        line.taxRate = choice.taxRateKey;
        line.unit = "Nos";
        var emptyIndex = state.lines.findIndex(function (item) {
            return !item.product && !String(item.name || "").trim() && !(parseFloat(item.price) || 0);
        });
        if (emptyIndex !== -1) state.lines.splice(emptyIndex, 1, line);
        else state.lines.push(line);
        closeProductModal();
        renderLines();
        renderTotals();
    }

    /* ---------- Line/addon events ---------- */
    function wireLineEvents() {
        $("linesBody").addEventListener("input", function (event) {
            var target = event.target;
            var key = target.getAttribute("data-key");
            var field = target.getAttribute("data-field");
            if (!key || !field) return;
            var line = state.lines.find(function (item) { return item.key === key; });
            if (!line) return;
            line[field] = target.value;
            renderTotals();
        });
        $("linesBody").addEventListener("change", function (event) {
            var target = event.target;
            var key = target.getAttribute("data-key");
            var field = target.getAttribute("data-field");
            if (!key || !field) return;
            var line = state.lines.find(function (item) { return item.key === key; });
            if (!line) return;
            line[field] = target.value;
            renderTotals();
        });
        $("linesBody").addEventListener("click", function (event) {
            var button = event.target.closest("[data-remove-line]");
            if (!button) return;
            var key = button.getAttribute("data-remove-line");
            state.lines = state.lines.filter(function (line) { return line.key !== key; });
            if (!state.lines.length) state.lines.push(blankLine());
            renderLines();
            renderTotals();
        });

        ["servicesBody", "chargesBody"].forEach(function (id) {
            var body = $(id);
            body.addEventListener("input", function (event) {
                var target = event.target;
                var key = target.getAttribute("data-addon-key");
                var field = target.getAttribute("data-addon-field");
                if (!key || !field) return;
                var row = state.services.concat(state.charges).find(function (item) { return item.key === key; });
                if (!row) return;
                row[field] = target.type === "checkbox" ? target.checked : target.value;
                renderTotals();
            });
            body.addEventListener("change", function (event) {
                var target = event.target;
                var key = target.getAttribute("data-addon-key");
                var field = target.getAttribute("data-addon-field");
                if (!key || !field) return;
                var row = state.services.concat(state.charges).find(function (item) { return item.key === key; });
                if (!row) return;
                row[field] = target.type === "checkbox" ? target.checked : target.value;
                renderTotals();
            });
            body.addEventListener("click", function (event) {
                var button = event.target.closest("[data-remove-addon]");
                if (!button) return;
                var key = button.getAttribute("data-remove-addon");
                state.services = state.services.filter(function (row) { return row.key !== key; });
                state.charges = state.charges.filter(function (row) { return row.key !== key; });
                renderAddons("service");
                renderAddons("charge");
                renderTotals();
            });
        });
    }

    function wireHeaderEvents() {
        $("docType").addEventListener("change", function () {
            state.header.docType = this.value;
            var type = DOC_TYPES[this.value] || DOC_TYPES.quotation;
            $("docNumber").placeholder = "Auto: " + type.prefix + "-<order no.>";
        });
        $("docNumber").addEventListener("input", function () { state.header.number = this.value; });
        $("docDate").addEventListener("input", function () { state.header.date = this.value; });
        $("refNo").addEventListener("input", function () { state.header.refNo = this.value; });
        $("stateOfSupply").addEventListener("change", function () { state.header.stateOfSupply = this.value; });
        $("paymentStatus").addEventListener("change", function () { state.header.paymentStatus = this.value; });
        $("termsDescription").addEventListener("input", function () { state.description = this.value; });
        $("roundOff").addEventListener("change", function () {
            state.roundOff = this.checked;
            if (this.checked && !String(state.roundDelta || "").trim()) {
                var totals = computeTotals();
                state.roundDelta = totals.grandTotal ? (totals.grandTotal - Math.floor(totals.grandTotal)).toFixed(2) : "";
                $("roundDelta").value = state.roundDelta;
            }
            if (!this.checked) {
                state.roundDelta = "";
                $("roundDelta").value = "";
            }
            renderTotals();
        });
        $("roundDelta").addEventListener("input", function () {
            state.roundDelta = this.value;
            if (String(this.value || "").trim()) {
                state.roundOff = true;
                $("roundOff").checked = true;
            }
            renderTotals();
        });

        ["addrFirstName", "addrLastName", "addrCompany", "addrStreet1", "addrStreet2", "addrCity", "addrPostal", "addrPhone", "addrState"].forEach(function (id) {
            $(id).addEventListener("input", function () {
                var map = {
                    addrFirstName: "firstName", addrLastName: "lastName", addrCompany: "companyName",
                    addrStreet1: "streetAddress1", addrStreet2: "streetAddress2", addrCity: "city",
                    addrPostal: "postalCode", addrPhone: "phone", addrState: "countryArea"
                };
                state.address[map[id]] = this.value;
            });
        });
        $("customerGstin").addEventListener("input", function () {
            if (!state.customer) state.customer = { id: "", name: "", phone: "", email: "", gstin: "" };
            state.customer.gstin = this.value;
        });
        $("customerEmail").addEventListener("input", function () {
            if (!state.customer) state.customer = { id: "", name: "", phone: "", email: "", gstin: "" };
            state.customer.email = this.value;
        });
    }

    /* ---------- Load / save ---------- */
    async function loadBootstrap() {
        try {
            var data = await window.OrderApi.getBootstrap();
            var companyState = data.shop && data.shop.companyAddress && data.shop.companyAddress.countryArea;
            var count = data.orders && data.orders.totalCount;
            if (companyState) state.header.stateOfSupply = companyState;
            state.header.refNo = "EST-" + String((count || 0) + 1).padStart(5, "0");
            $("stateOfSupply").value = state.header.stateOfSupply;
        } catch (err) {
            console.warn("Bootstrap failed", err);
        }
    }

    async function loadOrder(id) {
        var order = await window.OrderApi.loadDraftOrder(id);
        if (!order) throw new Error("Order not found.");
        state.orderId = order.id;
        state.orderNumber = order.number;
        state.originalLines = (order.lines || []).map(function (line) { return line.id; });
        state.originalAddons = (order.extraCharges || []).map(function (addon) { return addon.id; });
        state.originalDiscounts = (order.discounts || []).filter(function (discount) {
            return /round\s*off/i.test(discount.reason || "");
        }).map(function (discount) { return discount.id; });

        var meta = metadataMap(order.metadata);
        state.header.docType = STATUS_TO_DOC[meta.draft_status] || "quotation";
        state.header.number = meta.draft_number || "";
        state.header.date = meta.estimate_date || todayDDMMYYYY();
        state.header.refNo = meta.ref_no || ("EST-" + String(order.number).padStart(5, "0"));
        state.header.stateOfSupply = meta.state_of_supply || state.header.stateOfSupply;
        state.header.paymentStatus = meta.payment_status || "Pending";
        state.description = meta.terms_description || "";
        state.roundOff = !!(meta.round_off && meta.round_off !== "false");
        state.roundDelta = state.roundOff ? (meta.round_off === "true" ? "" : meta.round_off) : "";

        var address = order.shippingAddress || order.billingAddress;
        state.address = addressFromNode(address);
        state.customer = {
            id: (order.user && order.user.id) || "",
            name: [address && address.firstName, address && address.lastName].filter(Boolean).join(" ") ||
                [order.user && order.user.firstName, order.user && order.user.lastName].filter(Boolean).join(" ") ||
                "Customer",
            phone: (address && address.phone) || "",
            email: (order.user && order.user.email) || "",
            gstin: gstinFromMetadata(order.user && order.user.metadata, order.billingAddress && order.billingAddress.metadata, order.shippingAddress && order.shippingAddress.metadata, order.metadata)
        };

        var productLines = (order.lines || []).map(function (line) {
            var variant = line.variant || {};
            var product = variant.product || {};
            var price = line.unitPrice && line.unitPrice.net ? line.unitPrice.net.amount : 0;
            return {
                key: uid("line"),
                product: {
                    productId: product.id || "",
                    productName: product.name || line.productName || "",
                    variantId: variant.id || "",
                    variantName: variant.name || line.variantName || "",
                    sku: variant.sku || line.productSku || "",
                    categoryName: product.category && product.category.name,
                    hsn: hsnFromAttributes(variant.attributes, product.attributes),
                    price: price,
                    currency: (line.unitPrice && line.unitPrice.gross && line.unitPrice.gross.currency) || "INR",
                    taxRateKey: taxRateKeyFromPercent(line.taxRate)
                },
                name: line.productName || variant.name || "",
                description: [product.category && product.category.name, variant.sku || line.productSku].filter(Boolean).join(" · "),
                qty: String(line.quantity || 1),
                unit: "Nos",
                price: String(price || ""),
                taxRate: taxRateKeyFromPercent(line.taxRate)
            };
        });

        var customLines = [];
        try {
            var parsed = JSON.parse(meta.estimate_custom_lines || "[]");
            if (Array.isArray(parsed)) {
                customLines = parsed.map(function (line) {
                    return {
                        key: uid("line"), product: null, name: line.name || "", description: line.description || "",
                        qty: String(line.quantity || 1), unit: line.unit || "Nos", price: String(line.price || ""),
                        taxRate: line.tax_rate || "NONE"
                    };
                });
            }
        } catch (e) { /* ignore */ }

        state.lines = productLines.concat(customLines);
        if (!state.lines.length) state.lines = [blankLine()];

        state.services = [];
        state.charges = [];
        (order.extraCharges || []).forEach(function (addon) {
            var stored = parseAddonDescription(addon.description);
            var qty = stored.quantity || 1;
            var unitValue = qty > 0 ? (Number(addon.value) || 0) / qty : (Number(addon.value) || 0);
            var row = {
                key: uid(addon.type === "SERVICE" ? "service" : "charge"),
                name: addon.name || "",
                type: addon.type === "SERVICE" ? "SERVICE" : (addon.type || "OTHER"),
                valueType: addon.valueType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
                value: String(Number(unitValue.toFixed(2))),
                quantity: String(qty),
                hsn: stored.hsn || "",
                taxRate: addon.applyTaxes ? (stored.taxRate || taxRateKeyFromClassName(addon.taxClass && addon.taxClass.name)) : "NONE",
                applyDiscounts: !!addon.applyDiscounts
            };
            if (addon.type === "SERVICE") state.services.push(row);
            else state.charges.push(row);
        });

        $("pageTitle").textContent = "Edit Order #" + order.number;
        $("docType").value = state.header.docType;
        $("docNumber").value = state.header.number;
        $("docDate").value = state.header.date;
        $("refNo").value = state.header.refNo;
        $("stateOfSupply").value = state.header.stateOfSupply;
        $("paymentStatus").value = state.header.paymentStatus;
        $("termsDescription").value = state.description;
        $("roundOff").checked = state.roundOff;
        $("roundDelta").value = state.roundDelta;
        $("customerSearch").value = state.customer.name;
    }

    function parseAddonDescription(description) {
        var parsed = { taxRate: null, quantity: null, hsn: null };
        String(description || "").split(/[|;]/).forEach(function (raw) {
            var token = raw.trim();
            if (token.indexOf("estimate-gst:") === 0) parsed.taxRate = token.slice(13) || "NONE";
            else if (token.indexOf("estimate-qty:") === 0) {
                var qty = parseFloat(token.slice(13));
                if (Number.isFinite(qty) && qty > 0) parsed.quantity = qty;
            } else if (token.indexOf("estimate-hsn:") === 0) parsed.hsn = token.slice(13).trim() || null;
        });
        return parsed;
    }

    function addonInput(row, type) {
        var qty = parseFloat(row.quantity) || 1;
        var value = parseFloat(row.value) || 0;
        var effective = Number((value * qty).toFixed(2));
        var tokens = ["estimate-gst:" + row.taxRate];
        if (qty !== 1) tokens.push("estimate-qty:" + qty);
        if (String(row.hsn || "").trim()) tokens.push("estimate-hsn:" + String(row.hsn).trim());
        var taxClass = row.taxRate !== "NONE" ? taxClassForRate(row.taxRate) : null;
        return {
            name: String(row.name || "").trim(),
            ...(type ? { type: type } : {}),
            description: tokens.join("|"),
            valueType: row.valueType,
            value: String(effective),
            applyDiscounts: !!row.applyDiscounts,
            applyTaxes: row.taxRate !== "NONE",
            ...(row.taxRate !== "NONE" ? { taxRate: taxPercent(row.taxRate) } : {}),
            ...(taxClass ? { taxClass: taxClass.id } : {})
        };
    }

    function validateAddons(rows, label) {
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var value = parseFloat(row.value);
            if (!String(row.name || "").trim()) return "Give every " + label + " a name.";
            if (!Number.isFinite(value) || value <= 0) return "The " + label + " \"" + row.name + "\" needs a value greater than 0.";
            if (row.valueType === "PERCENTAGE" && value > 100) return "The " + label + " \"" + row.name + "\" cannot be more than 100%.";
            if ((parseFloat(row.quantity) || 0) <= 0) return "The " + label + " \"" + row.name + "\" needs a quantity greater than 0.";
        }
        return "";
    }

    async function saveOrder() {
        if (state.saving) return;
        if (!state.channel) {
            setStatus("No sales channel available. Select a channel from Profile first.", true);
            return;
        }

        var activeCharges = state.charges.filter(function (row) { return String(row.name || "").trim() || (parseFloat(row.value) || 0); });
        var activeServices = state.services.filter(function (row) { return String(row.name || "").trim() || (parseFloat(row.value) || 0); });
        var addonError = validateAddons(activeCharges, "extra charge") || validateAddons(activeServices, "service");
        if (addonError) { setStatus(addonError, true); return; }

        var filledLines = state.lines.filter(function (line) {
            return line.product || String(line.name || "").trim() || (parseFloat(line.price) || 0);
        });
        var productLines = filledLines.filter(function (line) { return line.product; }).map(function (line) {
            var price = parseFloat(line.price);
            return {
                variantId: line.product.variantId,
                quantity: Math.max(1, Math.round(parseFloat(line.qty) || 1)),
                forceNewLine: true,
                ...(Number.isFinite(price) && price ? { price: String(price) } : {}),
                ...(line.taxRate !== "NONE" ? { taxRate: taxPercent(line.taxRate) } : {})
            };
        });
        var customLines = filledLines.filter(function (line) { return !line.product; }).map(function (line) {
            return {
                name: String(line.name || "").trim(),
                description: line.description || "",
                quantity: Math.max(1, Math.round(parseFloat(line.qty) || 1)),
                unit: line.unit || "Nos",
                price: parseFloat(line.price) || 0,
                tax_rate: line.taxRate
            };
        });

        var chargeInputs = activeCharges.map(function (row) { return { name: row.name, input: addonInput(row, row.type) }; });
        var serviceInputs = activeServices.map(function (row) { return { name: row.name, input: addonInput(row, "SERVICE") }; });

        var totals = computeTotals();
        var roundOffDiscount = totals.roundDelta > 0 ? totals.roundDelta : 0;
        var doc = DOC_TYPES[state.header.docType] || DOC_TYPES.quotation;
        var metadata = [
            { key: "draft_status", value: doc.status },
            { key: "draft_number", value: state.header.number || "" },
            { key: "ref_no", value: state.header.refNo || "" },
            { key: "estimate_date", value: state.header.date || todayDDMMYYYY() },
            { key: "state_of_supply", value: state.header.stateOfSupply || "" },
            { key: "terms", value: state.description || "" },
            { key: "terms_description", value: state.description || "" },
            { key: "round_off", value: state.roundOff ? roundOffDiscount.toFixed(2) : "false" },
            { key: "estimate_type", value: "estimate_quotation" },
            { key: "payment_status", value: state.header.paymentStatus || "Pending" },
            { key: "estimate_custom_lines", value: JSON.stringify(customLines) }
        ];
        if (state.customer && state.customer.gstin) {
            metadata.push({ key: "gst_number", value: state.customer.gstin });
        }

        var address = addressInput();
        var orderInput = {
            channelId: state.channel.id,
            ...(state.customer && state.customer.id ? { user: state.customer.id } : {}),
            ...(state.customer && !state.customer.id && state.customer.email ? { userEmail: state.customer.email } : {}),
            ...(hasAddress(address) ? { shippingAddress: address, billingAddress: address } : {}),
            metadata: metadata
        };

        state.saving = true;
        $("saveBtn").disabled = true;
        setStatus("Saving order…", false);

        try {
            var order;
            if (state.orderId) {
                var updateResult = await window.OrderApi.draftOrderUpdate(state.orderId, orderInput);
                var updatePayload = updateResult.draftOrderUpdate || {};
                if (updatePayload.errors && updatePayload.errors.length) throw new Error(updatePayload.errors.map(function (e) { return e.message; }).join(" | "));
                order = updatePayload.order || { id: state.orderId, number: state.orderNumber };

                for (var i = 0; i < state.originalLines.length; i++) {
                    await window.OrderApi.orderLineDelete(state.originalLines[i]);
                }
                if (productLines.length) {
                    var linesResult = await window.OrderApi.orderLinesCreate(state.orderId, productLines);
                    var linesPayload = linesResult.orderLinesCreate || {};
                    if (linesPayload.errors && linesPayload.errors.length) throw new Error(linesPayload.errors.map(function (e) { return e.message; }).join(" | "));
                }
                for (var j = 0; j < state.originalAddons.length; j++) {
                    await window.OrderApi.orderExtraChargeDelete(state.originalAddons[j]);
                }
            } else {
                var createResult = await window.OrderApi.draftOrderCreate({
                    ...orderInput,
                    ...(productLines.length ? { lines: productLines } : {})
                });
                var createPayload = createResult.draftOrderCreate || {};
                if (createPayload.errors && createPayload.errors.length) throw new Error(createPayload.errors.map(function (e) { return e.message; }).join(" | "));
                order = createPayload.order;
            }

            if (!order || !order.id) throw new Error("Order was saved but could not be loaded.");

            var addonFailures = [];
            var retryAddons = [];
            var needsExtraChargePermission = false;
            var allAddons = chargeInputs.concat(serviceInputs);

            async function addOneAddon(item) {
                try {
                    var addonResult = await window.OrderApi.orderExtraChargeAdd(order.id, item.input);
                    var addonPayload = addonResult.orderExtraChargeAdd || {};
                    var errors = addonPayload.errors || [];
                    if (errors.length) {
                        if (errors.some(function (e) { return e.code === "EXTRA_CHARGES_NOT_ALLOWED"; })) {
                            needsExtraChargePermission = true;
                            retryAddons.push(item);
                            return;
                        }
                        addonFailures.push(item.name + ": " + errors.map(function (e) { return e.message; }).join(", "));
                    }
                } catch (err) {
                    addonFailures.push(item.name + ": " + err.message);
                }
            }

            for (var k = 0; k < allAddons.length; k++) {
                await addOneAddon(allAddons[k]);
            }

            if (needsExtraChargePermission && state.channel) {
                try {
                    await window.OrderApi.enableExtraCharges(state.channel.id);
                    for (var r = 0; r < retryAddons.length; r++) {
                        var retryItem = retryAddons[r];
                        try {
                            var retryResult = await window.OrderApi.orderExtraChargeAdd(order.id, retryItem.input);
                            var retryPayload = retryResult.orderExtraChargeAdd || {};
                            if (retryPayload.errors && retryPayload.errors.length) {
                                addonFailures.push(retryItem.name + ": " + retryPayload.errors.map(function (e) { return e.message; }).join(", "));
                            }
                        } catch (retryError) {
                            addonFailures.push(retryItem.name + ": " + retryError.message);
                        }
                    }
                } catch (enableError) {
                    addonFailures.push("Extra charges: " + enableError.message);
                }
            }

            await window.OrderApi.getOrder(order.id);

            if (state.orderId) {
                for (var d = 0; d < state.originalDiscounts.length; d++) {
                    await window.OrderApi.orderDiscountDelete(state.originalDiscounts[d]);
                }
            }
            if (roundOffDiscount > 0) {
                var discountResult = await window.OrderApi.orderDiscountAdd(order.id, roundOffDiscount, "Round off adjustment");
                var discountPayload = discountResult.orderDiscountAdd || {};
                if (discountPayload.errors && discountPayload.errors.length) {
                    addonFailures.push("Round off: " + discountPayload.errors.map(function (e) { return e.message; }).join(", "));
                }
            }

            state.orderId = order.id;
            state.orderNumber = order.number || state.orderNumber;
            if (state.orderNumber) {
                $("pageTitle").textContent = "Edit Order #" + state.orderNumber;
            }

            try {
                var snapshot = await window.OrderApi.loadDraftOrder(order.id);
                state.originalLines = (snapshot.lines || []).map(function (line) { return line.id; });
                state.originalAddons = (snapshot.extraCharges || []).map(function (addon) { return addon.id; });
                state.originalDiscounts = (snapshot.discounts || []).filter(function (discount) {
                    return /round\s*off/i.test(discount.reason || "");
                }).map(function (discount) { return discount.id; });
            } catch (snapshotError) {
                console.warn("Could not refresh saved order state", snapshotError);
            }

            if (addonFailures.length) {
                setStatus("Order saved, but some add-ons failed: " + addonFailures.join(" | "), true);
            } else {
                setStatus("Saved.", false);
            }
            showSaved();
        } catch (err) {
            console.error(err);
            setStatus(err.message || "Could not save the order.", true);
        } finally {
            state.saving = false;
            $("saveBtn").disabled = false;
        }
    }

    function showSaved() {
        var doc = DOC_TYPES[state.header.docType] || DOC_TYPES.quotation;
        $("savedMessage").textContent = doc.status + " saved as draft order #" + (state.orderNumber || "") + ".";
        $("savedStatus").textContent = "";
        $("savedModal").classList.remove("hidden");
        $("savedModal").classList.add("flex");
        state.documentData = null;
        savedData().then(function (data) {
            state.documentData = data;
        }).catch(function (err) {
            console.warn("Could not preload document", err);
        });
    }
    function closeSaved() {
        $("savedModal").classList.add("hidden");
        $("savedModal").classList.remove("flex");
    }

    async function savedData() {
        if (!state.orderId) throw new Error("Save the order first.");
        if (state.documentData && state.documentData.order) return state.documentData;
        var data = await window.OrderApi.loadDocumentData(state.orderId);
        if (!data || !data.order) throw new Error("Could not load the saved order.");
        state.documentData = data;
        return data;
    }
    async function doPrint() {
        try {
            var data = await savedData();
            await window.OrderDocument.print(data);
        } catch (err) { $("savedStatus").textContent = err.message; }
    }
    async function doPdf() {
        try {
            $("savedStatus").textContent = "Preparing PDF…";
            var data = await savedData();
            await window.OrderDocument.downloadPdf(data);
            $("savedStatus").textContent = "PDF downloaded.";
        } catch (err) { $("savedStatus").textContent = err.message; }
    }
    async function doWhatsApp() {
        try {
            var data = state.documentData;
            if (!data) data = await savedData();
            var phone = (state.address && state.address.phone) || (state.customer && state.customer.phone) || "";
            if (!phone) {
                phone = window.prompt("WhatsApp number for this customer (with country code):", "") || "";
                if (!phone) return;
            }
            $("savedStatus").textContent = "Preparing PDF…";
            var result = await window.OrderDocument.shareWhatsApp(data, phone);
            $("savedStatus").textContent = result === "shared" ? "Shared." : "PDF downloaded — attach it in WhatsApp.";
        } catch (err) {
            if (err && err.name === "AbortError") return;
            $("savedStatus").textContent = err.message || "Could not share on WhatsApp.";
        }
    }

    /* ---------- Init ---------- */
    async function init() {
        var allowed = await window.OrderApi.requireStaff("../../../login/");
        if (!allowed) return;

        initSelects();
        wireCustomerSearch();
        wireLineEvents();
        wireHeaderEvents();

        $("app").classList.remove("hidden");
        $("newCustomerBtn").addEventListener("click", openCustomerModal);
        $("closeCustomerModal").addEventListener("click", closeCustomerModal);
        $("cancelCustomerBtn").addEventListener("click", closeCustomerModal);
        $("createCustomerBtn").addEventListener("click", createCustomer);

        $("addProductBtn").addEventListener("click", openProductModal);
        $("closeProductModal").addEventListener("click", closeProductModal);
        $("addCustomLineBtn").addEventListener("click", function () {
            state.lines.push(blankLine());
            renderLines();
        });
        $("addServiceBtn").addEventListener("click", function () {
            state.services.push(blankAddon(true));
            renderAddons("service");
        });
        $("addChargeBtn").addEventListener("click", function () {
            state.charges.push(blankAddon(false));
            renderAddons("charge");
        });
        $("saveBtn").addEventListener("click", saveOrder);
        $("savedPrintBtn").addEventListener("click", doPrint);
        $("savedPdfBtn").addEventListener("click", doPdf);
        $("savedWhatsappBtn").addEventListener("click", doWhatsApp);
        $("savedOpenBtn").addEventListener("click", function () {
            if (!state.orderId) return;
            window.open("../document/?id=" + encodeURIComponent(state.orderId), "_blank");
        });
        $("savedNewBtn").addEventListener("click", function () {
            window.location.href = window.location.pathname;
        });

        $("productSearch").addEventListener("input", function () {
            var query = this.value.trim();
            clearTimeout(searchTimer);
            if (query.length < 2) {
                $("productResults").innerHTML = '<p class="text-sm text-gray-500">Type at least 2 characters to search.</p>';
                return;
            }
            searchTimer = setTimeout(async function () {
                try {
                    $("productResults").innerHTML = '<p class="text-sm text-gray-500">Searching…</p>';
                    var products = await window.OrderApi.searchProducts(query, state.channelSlug, 20);
                    renderProductResults(products);
                } catch (err) {
                    $("productResults").innerHTML = '<p class="text-sm text-red-400">' + esc(err.message) + '</p>';
                }
            }, 300);
        });
        $("productResults").addEventListener("click", function (event) {
            var button = event.target.closest("[data-product-index]");
            if (!button) return;
            selectVariant(Number(button.getAttribute("data-product-index")), Number(button.getAttribute("data-variant-index")));
        });

        $("docType").value = state.header.docType;
        $("docDate").value = state.header.date;
        $("paymentStatus").value = state.header.paymentStatus;

        try {
            state.channelSlug = window.getSaleorChannel ? window.getSaleorChannel() : "in";
            state.channel = await window.OrderApi.getChannelBySlug(state.channelSlug);
            if (state.channel) {
                state.channelSlug = state.channel.slug;
                $("channelBadge").textContent = state.channel.name || state.channel.slug;
                $("channelBadge").classList.remove("hidden");
            }
        } catch (err) {
            console.warn("Channel load failed", err);
        }

        try {
            state.taxClasses = await window.OrderApi.getTaxClasses();
        } catch (err) {
            console.warn("Tax classes failed", err);
        }

        var id = new URLSearchParams(window.location.search).get("id");
        if (id) {
            try {
                await loadOrder(id);
            } catch (err) {
                setStatus(err.message || "Could not load the order.", true);
            }
        } else {
            await loadBootstrap();
        }

        $("docType").value = state.header.docType;
        var currentType = DOC_TYPES[state.header.docType] || DOC_TYPES.quotation;
        $("docNumber").placeholder = "Auto: " + currentType.prefix + "-<order no.>";
        $("docNumber").value = state.header.number || "";
        $("docDate").value = state.header.date || todayDDMMYYYY();
        $("refNo").value = state.header.refNo || "";
        $("stateOfSupply").value = state.header.stateOfSupply || "Maharashtra";
        $("paymentStatus").value = state.header.paymentStatus || "Pending";
        $("termsDescription").value = state.description || "";
        $("roundOff").checked = !!state.roundOff;
        $("roundDelta").value = state.roundDelta || "";

        renderAll();
    }

    window.__orderSelectVariant = selectVariant;
    document.addEventListener("DOMContentLoaded", init);
})();
