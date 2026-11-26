/* Shared Saleor helpers for the staff order builder / document pages. */
(function () {
    "use strict";

    var GRAPHQL_URL = function () {
        return (window.API_BASE_URL || "https://api.b-oneinterior.com") + "/graphql/";
    };

    function token() {
        return localStorage.getItem("saleor_auth_token") || "";
    }

    async function refreshToken() {
        var refresh = localStorage.getItem("saleor_refresh_token");
        if (!refresh) return false;

        try {
            var res = await fetch(GRAPHQL_URL(), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    query:
                        'mutation { tokenRefresh(refreshToken: "' +
                        refresh.replace(/"/g, '\\"') +
                        '") { token errors { field message } } }'
                })
            });
            var json = await res.json();
            var next = json && json.data && json.data.tokenRefresh && json.data.tokenRefresh.token;
            if (next) {
                localStorage.setItem("saleor_auth_token", next);
                return true;
            }
        } catch (err) {
            console.warn("Token refresh failed", err);
        }
        return false;
    }

    function isExpiredError(error) {
        var message = String((error && error.message) || "").toLowerCase();
        return message.indexOf("expired") !== -1 || message.indexOf("signature has expired") !== -1;
    }

    async function gql(query, variables) {
        var headers = { "Content-Type": "application/json" };
        var auth = token();
        if (auth) headers.Authorization = "Bearer " + auth;

        async function run() {
            var res = await fetch(GRAPHQL_URL(), {
                method: "POST",
                headers: headers,
                body: JSON.stringify({ query: query, variables: variables || {} })
            });
            return res.json();
        }

        var json = await run();

        if (json && json.errors && json.errors.some(isExpiredError)) {
            var refreshed = await refreshToken();
            if (refreshed) {
                headers.Authorization = "Bearer " + token();
                json = await run();
            }
        }

        if (json && json.errors && json.errors.length) {
            throw new Error(json.errors.map(function (e) { return e.message; }).join(" | "));
        }

        return (json && json.data) || {};
    }

    function collectErrors(result, path) {
        var node = result;
        var parts = String(path || "").split(".");
        for (var i = 0; i < parts.length; i++) {
            node = node && node[parts[i]];
        }
        return (node && node.errors) || [];
    }

    async function requireStaff(loginUrl, deniedUrl) {
        var auth = token();
        if (!auth) {
            window.location.replace(loginUrl || "../login/");
            return false;
        }

        var staff = !!(window.isSaleorStaff && window.isSaleorStaff());
        if (!staff) {
            try {
                var data = await gql("query { me { isStaff } }");
                staff = !!(data.me && data.me.isStaff);
                localStorage.setItem("saleor_user_is_staff", staff ? "true" : "false");
            } catch (err) {
                staff = false;
            }
        }

        if (!staff) {
            var target = deniedUrl || "../profile/";
            document.body.innerHTML =
                '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0a;color:#fff;font-family:Inter,Arial,sans-serif;padding:24px;text-align:center">' +
                '<div><h1 style="color:#D4AF37;font-size:22px;margin:0 0 8px">Staff access only</h1>' +
                '<p style="color:#aaa;margin:0 0 18px">This area is available to staff accounts.</p>' +
                '<a href="' + target + '" style="display:inline-block;background:#D4AF37;color:#111;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px">Back to profile</a></div></div>';
            return false;
        }

        return true;
    }

    async function getChannels() {
        var data = await gql("query { channels { id slug name isActive currencyCode } }");
        return data.channels || [];
    }

    async function getChannelBySlug(slug) {
        var selected = (slug || "").toLowerCase();
        try {
            var channels = await getChannels();
            var found = channels.find(function (c) { return c.slug === selected && c.isActive !== false; });
            if (found) return found;
            found = channels.find(function (c) { return c.isActive !== false; });
            if (found) return found;
        } catch (err) {
            console.warn("Channel list unavailable, trying direct channel lookup", err);
        }

        try {
            var data = await gql(
                "query ChannelBySlug($slug: String!) { channel(slug: $slug) { id slug name isActive currencyCode } }",
                { slug: selected || "in" }
            );
            if (data.channel) return data.channel;
        } catch (err) {
            console.warn("Direct channel lookup failed", err);
        }

        return null;
    }

    async function getBootstrap() {
        return gql(
            "query { shop { companyAddress { countryArea } } orders(first: 1) { totalCount } }"
        );
    }

    async function searchCustomers(query, first) {
        var data = await gql(
            "query CustomerSearch($query: String!, $first: Int!) {" +
            "  customers(filter: { search: $query }, first: $first) {" +
            "    edges { node {" +
            "      id firstName lastName email" +
            "      metadata { key value }" +
            "      defaultBillingAddress {" +
            "        firstName lastName companyName streetAddress1 streetAddress2 city postalCode countryArea phone" +
            "        country { code } metadata { key value }" +
            "      }" +
            "    } }" +
            "  }" +
            "}",
            { query: query, first: first || 20 }
        );
        return (((data.customers || {}).edges) || []).map(function (edge) { return edge.node; });
    }

    async function createCustomer(input) {
        return gql(
            "mutation CustomerCreate($input: UserCreateInput!) {" +
            "  customerCreate(input: $input) {" +
            "    errors { code field message }" +
            "    user { id firstName lastName email defaultBillingAddress { phone } }" +
            "  }" +
            "}",
            { input: input }
        );
    }

    async function searchProducts(query, channelSlug, first) {
        var data = await gql(
            "query ProductSearch($query: String!, $channel: String!, $first: Int!) {" +
            "  search: products(filter: { search: $query }, channel: $channel, first: $first) {" +
            "    edges { node {" +
            "      id name" +
            "      thumbnail { url }" +
            "      category { id name }" +
            "      taxClass { id name }" +
            "      productType { taxClass { name } }" +
            "      attributes { attribute { name } values { name } }" +
            "      variants {" +
            "        id name sku" +
            "        attributes { attribute { name } values { name } }" +
            "        channelListings { channel { slug } price { amount currency } }" +
            "      }" +
            "    } }" +
            "  }" +
            "}",
            { query: query, channel: channelSlug, first: first || 20 }
        );
        return ((((data.search || {}).edges) || []).map(function (edge) { return edge.node; }));
    }

    async function getTaxClasses() {
        var data = await gql("query { taxClasses(first: 100) { edges { node { id name } } } }");
        return ((((data.taxClasses || {}).edges) || []).map(function (edge) { return edge.node; }));
    }

    async function draftOrderCreate(input) {
        return gql(
            "mutation DraftOrderCreate($input: DraftOrderCreateInput!) {" +
            "  draftOrderCreate(input: $input) {" +
            "    errors { code field message }" +
            "    order { id number status }" +
            "  }" +
            "}",
            { input: input }
        );
    }

    async function draftOrderUpdate(id, input) {
        return gql(
            "mutation DraftOrderUpdate($id: ID!, $input: DraftOrderInput!) {" +
            "  draftOrderUpdate(id: $id, input: $input) {" +
            "    errors { code field message }" +
            "    order { id number status }" +
            "  }" +
            "}",
            { id: id, input: input }
        );
    }

    async function orderLinesCreate(id, input) {
        return gql(
            "mutation OrderLinesCreate($id: ID!, $input: [OrderLineCreateInput!]!) {" +
            "  orderLinesCreate(id: $id, input: $input) {" +
            "    errors { code field message }" +
            "    order { id }" +
            "  }" +
            "}",
            { id: id, input: input }
        );
    }

    async function orderLineDelete(id) {
        return gql(
            "mutation OrderLineDelete($id: ID!) {" +
            "  orderLineDelete(id: $id) { errors { code field message } order { id } }" +
            "}",
            { id: id }
        );
    }

    async function orderExtraChargeAdd(orderId, input) {
        return gql(
            "mutation OrderExtraChargeAdd($orderId: ID!, $input: OrderExtraChargeInput!) {" +
            "  orderExtraChargeAdd(orderId: $orderId, input: $input) {" +
            "    errors { code field message }" +
            "    orderExtraCharge { id name type valueType value applyDiscounts applyTaxes }" +
            "  }" +
            "}",
            { orderId: orderId, input: input }
        );
    }

    async function enableExtraCharges(channelId) {
        return gql(
            "mutation EnableExtraCharges($id: ID!, $input: ChannelUpdateInput!) {" +
            "  channelUpdate(id: $id, input: $input) { errors { code field message } channel { id } }" +
            "}",
            { id: channelId, input: { orderSettings: { allowExtraCharges: true } } }
        );
    }

    async function orderExtraChargeDelete(id) {
        return gql(
            "mutation OrderExtraChargeDelete($id: ID!) {" +
            "  orderExtraChargeDelete(id: $id) { errors { code field message } }" +
            "}",
            { id: id }
        );
    }

    async function orderDiscountAdd(orderId, value, reason) {
        return gql(
            "mutation OrderDiscountAdd($orderId: ID!, $value: PositiveDecimal!, $reason: String) {" +
            "  orderDiscountAdd(orderId: $orderId, input: { value: $value, valueType: FIXED, reason: $reason }) {" +
            "    errors { code field message }" +
            "    order { id number }" +
            "  }" +
            "}",
            { orderId: orderId, value: String(value), reason: reason }
        );
    }

    async function orderDiscountDelete(discountId) {
        return gql(
            "mutation OrderDiscountDelete($discountId: ID!) {" +
            "  orderDiscountDelete(discountId: $discountId) { errors { code field message } order { id } }" +
            "}",
            { discountId: discountId }
        );
    }

    async function updateMetadata(id, input) {
        return gql(
            "mutation UpdateMetadata($id: ID!, $input: [MetadataInput!]!) {" +
            "  updateMetadata(id: $id, input: $input) { errors { code field message } }" +
            "}",
            { id: id, input: input }
        );
    }

    async function deleteMetadata(id, keys) {
        return gql(
            "mutation DeleteMetadata($id: ID!, $keys: [String!]!) {" +
            "  deleteMetadata(id: $id, keys: $keys) { errors { code field message } }" +
            "}",
            { id: id, keys: keys }
        );
    }

    async function getOrder(id) {
        var data = await gql(
            "query OrderRefresh($id: ID!) { order(id: $id) { id number undiscountedTotal { gross { amount currency } } total { gross { amount currency } } } }",
            { id: id }
        );
        return data.order;
    }

    var ADDRESS_FRAGMENT =
        "fragment OrderAddress on Address {" +
        " firstName lastName companyName streetAddress1 streetAddress2 city postalCode countryArea phone" +
        " country { code country } metadata { key value }" +
        "}";

    async function loadDraftOrder(id) {
        var data = await gql(
            ADDRESS_FRAGMENT +
            " query OrderEdit($id: ID!) {" +
            "  order(id: $id) {" +
            "    id number status metadata { key value }" +
            "    user { id firstName lastName email metadata { key value } }" +
            "    billingAddress { ...OrderAddress }" +
            "    shippingAddress { ...OrderAddress }" +
            "    discounts { id name reason }" +
            "    lines {" +
            "      id quantity productName productSku variantName taxRate" +
            "      unitPrice { net { amount } gross { amount currency } }" +
            "      totalPrice { net { amount } gross { amount currency } }" +
            "      variant {" +
            "        id name sku" +
            "        attributes { attribute { name } values { name } }" +
            "        product { id name category { name } attributes { attribute { name } values { name } } }" +
            "      }" +
            "    }" +
            "    extraCharges {" +
            "      id name type description valueType value applyDiscounts applyTaxes" +
            "      taxClass { name }" +
            "      undiscountedAmount { net { amount } gross { amount } }" +
            "      total { net { amount } gross { amount } }" +
            "    }" +
            "  }" +
            "}",
            { id: id }
        );
        return data.order;
    }

    async function loadDocumentData(id) {
        var data = await gql(
            ADDRESS_FRAGMENT +
            " query OrderDocument($id: ID!) {" +
            "  order(id: $id) {" +
            "    id number created statusDisplay paymentStatusDisplay shippingMethodName customerNote" +
            "    metadata { key value }" +
            "    subtotal { net { amount currency } gross { amount currency } }" +
            "    shippingPrice { net { amount } gross { amount } }" +
            "    total { net { amount currency } gross { amount currency } }" +
            "    undiscountedTotal { net { amount } gross { amount } }" +
            "    discounts { name reason value valueType total { amount currency } }" +
            "    billingAddress { ...OrderAddress }" +
            "    shippingAddress { ...OrderAddress }" +
            "    user { firstName lastName email defaultBillingAddress { phone } metadata { key value } }" +
            "    lines {" +
            "      quantity productName productSku variantName taxRate" +
            "      unitPrice { net { amount } gross { amount } }" +
            "      totalPrice { net { amount } gross { amount } }" +
            "      variant {" +
            "        name sku" +
            "        attributes { attribute { name } values { name } }" +
            "        product { attributes { attribute { name } values { name } } }" +
            "      }" +
            "    }" +
            "    extraCharges {" +
            "      id name type description valueType value applyDiscounts applyTaxes" +
            "      taxClass { name }" +
            "      undiscountedAmount { net { amount } gross { amount } }" +
            "      total { net { amount } gross { amount } }" +
            "    }" +
            "  }" +
            "  shop {" +
            "    name domain { host }" +
            "    companyAddress { ...OrderAddress }" +
            "    metadata { key value }" +
            "  }" +
            "}",
            { id: id }
        );
        return data;
    }

    async function getDraftOrders(channelId) {
        var filter = { metadata: [{ key: "estimate_type", value: "estimate_quotation" }] };
        if (channelId) filter.channels = [channelId];

        var data = await gql(
            "query DraftOrders($filter: OrderDraftFilterInput) {" +
            "  draftOrders(first: 50, sortBy: { field: CREATED_AT, direction: DESC }, filter: $filter) {" +
            "    edges { node {" +
            "      id number created status total { gross { amount currency } }" +
            "      metadata { key value }" +
            "      user { firstName lastName email }" +
            "      billingAddress { firstName lastName }" +
            "      shippingAddress { firstName lastName }" +
            "      lines { quantity productName }" +
            "    } }" +
            "  }" +
            "}",
            { filter: filter }
        );
        return ((((data.draftOrders || {}).edges) || []).map(function (edge) { return edge.node; }));
    }

    window.OrderApi = {
        gql: gql,
        refreshToken: refreshToken,
        requireStaff: requireStaff,
        getChannels: getChannels,
        getChannelBySlug: getChannelBySlug,
        getBootstrap: getBootstrap,
        searchCustomers: searchCustomers,
        createCustomer: createCustomer,
        searchProducts: searchProducts,
        getTaxClasses: getTaxClasses,
        draftOrderCreate: draftOrderCreate,
        draftOrderUpdate: draftOrderUpdate,
        orderLinesCreate: orderLinesCreate,
        orderLineDelete: orderLineDelete,
        orderExtraChargeAdd: orderExtraChargeAdd,
        enableExtraCharges: enableExtraCharges,
        orderExtraChargeDelete: orderExtraChargeDelete,
        orderDiscountAdd: orderDiscountAdd,
        orderDiscountDelete: orderDiscountDelete,
        updateMetadata: updateMetadata,
        deleteMetadata: deleteMetadata,
        getOrder: getOrder,
        loadDraftOrder: loadDraftOrder,
        loadDocumentData: loadDocumentData,
        getDraftOrders: getDraftOrders
    };
})();
