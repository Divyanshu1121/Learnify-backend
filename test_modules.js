try {
    require('stripe');
    console.log('Stripe loaded');
} catch (e) {
    console.log('Stripe failed:', e.code);
}
try {
    require('axios');
    console.log('Axios loaded');
} catch (e) {
    console.log('Axios failed:', e.code);
}
try {
    require('express');
    console.log('Express loaded');
} catch (e) {
    console.log('Express failed:', e.code);
}
